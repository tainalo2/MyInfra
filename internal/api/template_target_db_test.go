package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"myinfra/internal/blueprint"
	"myinfra/internal/store"
)

func TestTemplateApplicationUsesExistingStandaloneServer(t *testing.T) {
	a, _ := leadAPI(t, false, store.CopyRole{})
	ctx := t.Context()
	if err := a.Store.CreateFirstUser(ctx, "u1", "hash"); err != nil {
		t.Fatal(err)
	}
	if err := a.Store.CreateServer(ctx, "u1", "solo-1", "Solo", "join-solo-1", "", "", "linked", nil, nil, nil, false); err != nil {
		t.Fatal(err)
	}
	run := blueprint.Build(blueprint.Body{Applications: []blueprint.App{{
		Name: "Site", SourceKind: "image", Source: "nginx:stable", Replicas: 1,
		Services: []blueprint.Service{{Name: "site", Image: "nginx:stable", Published: true, Listen: 80}},
	}}}, "", "solo-1")
	a.Replica = true // The test checks the database record without delivering to a real machine.
	if err := a.createRunApp(ctx, "u1", &run, 1); err != nil {
		t.Fatal(err)
	}
	app, err := a.Store.Application(ctx, "u1", run.Steps[1].ResourceID)
	if err != nil {
		t.Fatal(err)
	}
	if app.DestinationKind != "server" || app.ServerID != "solo-1" || app.ClusterID != "" {
		t.Fatalf("unexpected destination: %+v", app)
	}
	a.Replica = false
	body := blueprint.Body{Applications: []blueprint.App{{Name: "Another site", SourceKind: "image", Source: "nginx:stable", Replicas: 2}}}
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	if err := a.Store.CreateTemplate(ctx, "u1", "tpl-1", "Too many copies", raw); err != nil {
		t.Fatal(err)
	}
	rec := libraryCall(t, a.startTemplateRun, http.MethodPost, map[string]string{"id": "tpl-1"}, map[string]any{
		"targetServerId": "solo-1", "applications": body.Applications,
	})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "plusieurs copies") {
		t.Fatalf("unexpected response: %d %s", rec.Code, rec.Body.String())
	}
}
