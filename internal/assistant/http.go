package assistant

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"sync"

	harness "myinfra/internal/harness-router"
)

// Service wires keys, pricing, providers, router and meter behind HTTP.
//
// Keys is nil when no BYOK master key is configured: the routes answer
// assistant_unavailable and MyInfra serves everything else as usual.
type Service struct {
	Keys      *KeyStore
	Pricing   *Pricing
	Meter     *Meter
	Router    *harness.Router
	Providers map[string]Provider
	// Snapshot describes the caller's infrastructure in a few lines, for the
	// model. The API sets it, as it reads the store; nil sends none.
	Snapshot func(ctx context.Context) string
	// Toolbox gives the tools of MyInfra to the model, run as the person
	// of the request. The API sets it; nil offers none.
	Toolbox func(r *http.Request) Toolbox
	// Conversations keeps each person's conversations; nil keeps none.
	Conversations ConversationRepo
	// AccessVerifier is a function to check template access.
	// If nil, all access checks are denied.
	AccessVerifier func(ctx context.Context, userID, templateID string) bool

	// repo keeps the sealed keys at rest; nil keeps them in memory only.
	repo KeyRepo
	// rekeyed lists the providers New sealed again with the current master:
	// Persist writes them back, or the rotation would be done at each start
	// and the previous master could never be retired.
	rekeyed []string

	// siwc runs "Sign in with ChatGPT"; nil until EnableSubscription.
	siwc subscription

	// models keeps what each provider listed (see modelsFor).
	models modelCache

	// pending keeps the changes the model asked for, until the person
	// confirms or cancels them in the interface.
	pending actions
}

// KeyRepo keeps the sealed provider keys, in the exact form Export gives.
type KeyRepo interface {
	PutAssistantKey(ctx context.Context, provider, sealed string) error
	DeleteAssistantKey(ctx context.Context, provider string) error
}

// New builds the service around the BYOK master key. With a nil master the
// assistant is off: the service still answers, as unavailable. With a
// previous master, the sealed entries the current master does not open are
// sealed again with it.
func New(master, previous []byte, sealed map[string]string) (*Service, error) {
	p := DefaultPricing()
	s := &Service{
		Pricing:   p,
		Meter:     NewMeter(p),
		Router:    harness.NewRouter(harness.DefaultConfig()),
		Providers: map[string]Provider{"claude": Claude{}, "codex": OpenAI{}},
	}
	if master == nil {
		return s, nil
	}
	keys, err := NewKeyStore(master)
	if err != nil {
		return nil, err
	}
	keys.Import(sealed)
	if previous != nil {
		rekeyed, lost, err := keys.Rekey(previous)
		if err != nil {
			return nil, err
		}
		s.rekeyed = rekeyed
		if len(rekeyed) > 0 {
			slog.Info("clés BYOK rechiffrées avec la nouvelle clé maîtresse", "providers", rekeyed)
		}
		if len(lost) > 0 {
			slog.Warn("clés BYOK illisibles avec l'ancienne et la nouvelle clé maîtresse, à saisir de nouveau", "providers", lost)
		}
	}
	s.Keys = keys
	return s, nil
}

// Available tells whether provider keys can be kept: a BYOK master key is
// configured.
func (s *Service) Available() bool { return s != nil && s.Keys != nil }

// SupportsSubscriptionAuth checks whether a provider accepts subscription tokens.
func (s *Service) SupportsSubscriptionAuth(provider string) bool {
	prov, ok := s.Providers[provider]
	return ok && prov.SupportsSubscriptionAuth()
}

// Persist keeps the keys in repo from now on, and writes back the entries
// New sealed again with the current master.
func (s *Service) Persist(ctx context.Context, repo KeyRepo) error {
	if !s.Available() || repo == nil {
		return nil
	}
	s.repo = repo
	sealed := s.Keys.Export()
	for _, provider := range s.rekeyed {
		if err := repo.PutAssistantKey(ctx, provider, sealed[provider]); err != nil {
			return fmt.Errorf("clé BYOK %s rechiffrée non enregistrée : %w", provider, err)
		}
	}
	s.rekeyed = nil
	return nil
}

// Register mounts routes on mux under /api/assistant. Wrap auth outside if needed.
func (s *Service) Register(mux *http.ServeMux, wrap func(http.HandlerFunc) http.HandlerFunc) {
	if wrap == nil {
		wrap = func(h http.HandlerFunc) http.HandlerFunc { return h }
	}
	mux.HandleFunc("GET /api/assistant/status", wrap(s.status))
	mux.HandleFunc("GET /api/assistant/pricing", wrap(func(w http.ResponseWriter, r *http.Request) { writeJSON(w, 200, s.Pricing.List()) }))
	mux.HandleFunc("GET /api/assistant/providers", wrap(s.listProviders))
	mux.HandleFunc("PUT /api/assistant/pricing", wrap(s.setPrice))
	mux.HandleFunc("PUT /api/assistant/keys/{provider}", wrap(s.setKey))
	mux.HandleFunc("DELETE /api/assistant/keys/{provider}", wrap(s.deleteKey))
	mux.HandleFunc("GET /api/assistant/usage", wrap(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, s.Meter.Get(r.URL.Query().Get("session")))
	}))
	mux.HandleFunc("GET /api/assistant/usage/stream", wrap(s.stream))
	mux.HandleFunc("POST /api/assistant/chat", wrap(s.chat))
	mux.HandleFunc("POST /api/assistant/actions/{id}", wrap(s.decideAction))
	s.registerSubscription(mux, wrap)
	s.registerConversations(mux, wrap)
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("content-type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}

const noMasterKey = "assistant unavailable: no BYOK master key configured"

func (s *Service) listProviders(w http.ResponseWriter, r *http.Request) {
	type ProviderCapability struct {
		Provider                 string `json:"provider"`
		SupportsSubscriptionAuth bool   `json:"supports_subscription_auth"`
	}
	caps := make([]ProviderCapability, 0, len(s.Providers))
	for name, prov := range s.Providers {
		caps = append(caps, ProviderCapability{
			Provider:                 name,
			SupportsSubscriptionAuth: prov.SupportsSubscriptionAuth(),
		})
	}
	writeJSON(w, 200, caps)
}

func (s *Service) status(w http.ResponseWriter, r *http.Request) {
	if !s.Available() {
		writeJSON(w, 200, map[string]any{"enabled": false, "providers": []string{}, "api_keys": []string{}, "models": map[string][]ModelCapability{}, "assistant_unavailable": true, "reason": "no_master_key"})
		return
	}
	ps := s.providerNames()
	models := make(map[string][]ModelCapability)
	for _, provider := range ps {
		if _, ok := s.Providers[provider]; ok {
			models[provider] = s.modelsFor(r.Context(), provider)
		}
	}
	writeJSON(w, 200, map[string]any{"enabled": len(ps) > 0, "providers": ps, "models": models, "api_keys": s.apiKeyNames(), "chatgpt_signin": s.siwcClient() != nil, "chatgpt_connected": s.hasSubscription()})
}

func (s *Service) setPrice(w http.ResponseWriter, r *http.Request) {
	var p Price
	if json.NewDecoder(r.Body).Decode(&p) != nil || p.Provider == "" || p.Model == "" || p.InPerM < 0 || p.OutPerM < 0 {
		writeJSON(w, 400, map[string]string{"error": "invalid price"})
		return
	}
	s.Pricing.Set(p)
	w.WriteHeader(204)
}

func (s *Service) setKey(w http.ResponseWriter, r *http.Request) {
	if !s.Available() {
		writeJSON(w, 503, map[string]string{"error": noMasterKey})
		return
	}
	var b struct {
		Key  string `json:"key"`
		Type string `json:"type"` // "api_key" or "subscription_token"
	}
	if json.NewDecoder(r.Body).Decode(&b) != nil || b.Key == "" {
		writeJSON(w, 400, map[string]string{"error": "invalid key"})
		return
	}
	provider := r.PathValue("provider")

	// Validate credential type against provider capability
	if b.Type == "subscription_token" && !s.SupportsSubscriptionAuth(provider) {
		writeJSON(w, 403, map[string]string{"error": "subscription_token not supported for this provider"})
		return
	}

	// Default to api_key if not specified (backward compatibility)
	if b.Type == "" {
		b.Type = "api_key"
	}

	s.forgetModels()
	if s.Keys.Set(provider, b.Key) != nil {
		writeJSON(w, 400, map[string]string{"error": "invalid key"})
		return
	}
	if s.repo != nil {
		if err := s.repo.PutAssistantKey(r.Context(), provider, s.Keys.Export()[provider]); err != nil {
			slog.Error("clé BYOK non enregistrée", "provider", provider, "err", err)
			writeJSON(w, 500, map[string]string{"error": "key not saved"})
			return
		}
	}
	w.WriteHeader(204)
}

func (s *Service) deleteKey(w http.ResponseWriter, r *http.Request) {
	if !s.Available() {
		writeJSON(w, 503, map[string]string{"error": noMasterKey})
		return
	}
	provider := r.PathValue("provider")
	if s.repo != nil {
		if err := s.repo.DeleteAssistantKey(r.Context(), provider); err != nil {
			slog.Error("clé BYOK non supprimée", "provider", provider, "err", err)
			writeJSON(w, 500, map[string]string{"error": "key not deleted"})
			return
		}
	}
	s.Keys.Delete(provider)
	s.forgetModels()
	w.WriteHeader(204)
}

func (s *Service) stream(w http.ResponseWriter, r *http.Request) {
	fl, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", 500)
		return
	}
	id := r.URL.Query().Get("session")
	ch, cancel := s.Meter.Subscribe(id)
	defer cancel()
	w.Header().Set("content-type", "text/event-stream")
	w.Header().Set("cache-control", "no-cache")
	send := func(v Snapshot) { b, _ := json.Marshal(v); fmt.Fprintf(w, "data: %s\n\n", b); fl.Flush() }
	send(s.Meter.Get(id))
	for {
		select {
		case <-r.Context().Done():
			return
		case v := <-ch:
			send(v)
		}
	}
}

type chatReq struct {
	Session         string          `json:"session"`
	Provider        string          `json:"provider"`
	Model           string          `json:"model"`
	ReasoningEffort ReasoningEffort `json:"reasoning_effort,omitempty"`
	Page            string          `json:"page,omitempty"`        // page name for dynamic context resolution
	ResourceID      string          `json:"resource_id,omitempty"` // resource id for access control
	Path            string          `json:"path,omitempty"`        // page open in the interface
	Lang            string          `json:"lang,omitempty"`        // interface language
	Stream          bool            `json:"stream,omitempty"`      // progress as NDJSON, then the answer
	Messages        []Message       `json:"messages"`
}

func (s *Service) chat(w http.ResponseWriter, r *http.Request) {
	var q chatReq
	if json.NewDecoder(r.Body).Decode(&q) != nil || q.Session == "" {
		writeJSON(w, 400, map[string]string{"error": "invalid request"})
		return
	}
	// Authorization is checked here too, before the provider lookup: a
	// read-only role never opens a turn, whatever the UI showed.
	if role := RoleOf(r.Context()); !CanChat(role) {
		writeJSON(w, 403, map[string]string{"error": "Droits insuffisants."})
		return
	}
	if !s.Available() {
		writeJSON(w, 200, map[string]any{"assistant_unavailable": true, "reason": "no_master_key"})
		return
	}
	prov, ok := s.Providers[q.Provider]
	key, kerr := s.credentialFor(r.Context(), q.Provider)
	if kerr != nil {
		writeJSON(w, 502, map[string]string{"error": kerr.Error()})
		return
	}
	if !ok || key == "" {
		writeJSON(w, 200, map[string]any{"assistant_unavailable": true})
		return
	}

	// Set default reasoning effort if not provided
	if q.ReasoningEffort == "" {
		q.ReasoningEffort = ReasoningMedium
	}

	// Create resource access verifier: checks if the user can access the template.
	// If no resource ID is provided or the page is not template_editor,
	// the verifier always returns true (no restriction).
	resourceAccessVerifier := func(userID, resourceID string) bool {
		if q.Page != "template_editor" {
			return true
		}
		// Delegate actual access check to a method that looks up the template
		// and verifies the user's access based on role permissions.
		return s.CanAccessTemplate(r.Context(), userID, resourceID)
	}

	route, err := s.Router.Route(harness.RouteRequest{
		User:        UserOf(r.Context()),
		Role:        RoleOf(r.Context()),
		Page:        q.Page,
		ResourceID:  q.ResourceID,
		ProviderKey: key,
	}, resourceAccessVerifier)
	if err != nil {
		if errors.Is(err, harness.ErrReadOnly) {
			writeJSON(w, 403, map[string]string{"error": "Droits insuffisants."})
			return
		}
		writeJSON(w, 400, map[string]string{"error": err.Error()})
		return
	}
	system := s.systemPrompt(r.Context(), route.SystemPrompt, q, RoleOf(r.Context()))
	var box Toolbox
	if s.Toolbox != nil {
		box = s.Toolbox(r)
	}
	guard := harness.NewToolGuard(route.Profile)
	tools := toolsFor(r.Context(), box, guard)
	// With stream, the person follows the turn: one JSON line per progress
	// event, then the answer as a "done" (or "error") line. Without it, the
	// answer alone, as before.
	var progress func(Progress)
	reply := func(code int, body map[string]any) { writeJSON(w, code, body) }
	if q.Stream {
		fl, _ := w.(http.Flusher)
		w.Header().Set("content-type", "application/x-ndjson")
		w.Header().Set("cache-control", "no-cache")
		w.WriteHeader(200)
		var mu sync.Mutex
		line := func(v any) {
			mu.Lock()
			defer mu.Unlock()
			b, _ := json.Marshal(v)
			_, _ = w.Write(append(b, '\n'))
			if fl != nil {
				fl.Flush()
			}
		}
		progress = func(p Progress) { line(p) }
		reply = func(code int, body map[string]any) {
			body["type"] = "done"
			if code >= 300 {
				body["type"], body["status"] = "error", code
			}
			line(body)
		}
	}
	user, canUse := prov.(ToolUser)
	if !canUse || len(tools) == 0 {
		resp, err := prov.Complete(r.Context(), q.Model, system, q.Messages, key, q.ReasoningEffort)
		if err != nil {
			reply(502, map[string]any{"error": err.Error()})
			return
		}
		snap := s.Meter.Record(q.Session, q.Provider, q.Model, resp.Usage)
		reply(200, map[string]any{"text": resp.Text, "usage": snap})
		return
	}
	res, err := s.converse(r.Context(), user, ToolRequest{
		Model: q.Model, System: system, Messages: q.Messages, Tools: tools, Key: key, Effort: q.ReasoningEffort,
	}, box, guard, route.MaxTurns, progress)
	snap := s.Meter.Record(q.Session, q.Provider, q.Model, res.Usage)
	if err != nil {
		reply(502, map[string]any{"error": err.Error()})
		return
	}
	out := map[string]any{"text": res.Text, "usage": snap}
	if len(res.Used) > 0 {
		out["tools"] = res.Used
	}
	if len(res.Actions) > 0 {
		out["actions"] = res.Actions
	}
	reply(200, out)
}

// CanAccessTemplate checks if a user can access a template for editing.
// Returns true if the user has edit permissions on the template.
func (s *Service) CanAccessTemplate(ctx context.Context, userID, templateID string) bool {
	if s.AccessVerifier == nil {
		// No verifier available; default to denying access
		return false
	}

	// Use the verifier to check access
	return s.AccessVerifier(ctx, userID, templateID)
}
