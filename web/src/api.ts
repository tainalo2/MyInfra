import { currentLang, text, textError } from "./i18n";

export class ApiError extends Error {
  // code is the server's name for the error, when it gives one.
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

const authPaths = ["/api/setup", "/api/session", "/api/session/totp", "/api/password"];

// Last answer of each read, kept for the tab: a page opened again shows what
// it had at once, then refreshes, instead of an empty skeleton every time.
const answers = new Map<string, unknown>();

const returnKey = "myinfra.return";

// returnPath is where to go back after signing in again: the page the person
// was on when the session ran out.
export function returnPath() {
  try {
    const path = sessionStorage.getItem(returnKey);
    sessionStorage.removeItem(returnKey);
    if (path && path.startsWith("/") && !path.startsWith("//") && !path.startsWith("/entree")) return path;
  } catch {
    // Storage blocked: back to the start.
  }
  return "/";
}

export function peek<T>(path: string): T | null {
  return (answers.get(path) as T | undefined) ?? null;
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const read = !init?.method || init.method === "GET";
  if (!read && path === "/api/session") answers.clear();
  const headers = new Headers(init?.headers);
  headers.set("Accept-Language", currentLang());
  if (init?.body) {
    headers.set("content-type", "application/json");
  }
  let res: Response;
  try {
    res = await fetch(path, { ...init, headers });
  } catch {
    throw new ApiError(text("err.network"));
  }
  if (res.status === 204) {
    return undefined as T;
  }
  const raw = await res.text();
  let body: any = {};
  if (raw) {
    try {
      body = JSON.parse(raw);
    } catch {
      throw new ApiError(textError(undefined, undefined, ""));
    }
  }
  if (!res.ok) {
    if (res.status === 401) answers.clear();
    if (res.status === 401 && !authPaths.includes(path) && !location.pathname.startsWith("/entree")) {
      try {
        sessionStorage.setItem(returnKey, location.pathname + location.search);
      } catch {
        // Storage blocked: the person starts again from the home page.
      }
      location.assign("/entree");
    }
    throw new ApiError(textError(body.code, body.params, body.error || ""), body.code);
  }
  if (read) answers.set(path, body);
  return body as T;
}

export type LocalImage = {
  id: string;
  ref: string;
  name: string;
  tag: string;
  source: "upload" | "url";
  sourceUrl?: string;
  size: number;
  platform?: string;
  ports: number[];
  volumes: string[];
  usedBy: string[];
  createdAt: string;
};

export type Secret = {
  id: string;
  kind: string;
  name: string;
  provider?: string;
  fingerprint?: string;
  publicKey?: string;
  hint?: string;
  keyId?: string;
  hasPrivate: boolean;
  createdAt: string;
};

export type StorageOption = {
  id: string;
  label: string;
  minGb: number;
  maxGb: number;
  hourlyPerGb?: string;
  monthlyPerGb?: string;
  required?: boolean;
};

export type Offer = {
  id: string;
  monthlyId?: string;
  name: string;
  location: string;
  vcpu: number;
  memoryMb: number;
  diskGb: number;
  gpus?: number;
  gpu?: string;
  hourly?: string;
  monthly?: string;
  storage?: StorageOption[];
};

export type Project = { id: string; name: string };

export type Catalog = {
  provider: string;
  currency: string;
  location: string;
  locations: { id: string; label: string }[];
  periods: string[];
  note: string;
  offers: Offer[];
};

export type Plan = {
  offerId: string;
  name: string;
  location: string;
  period: string;
  hourly?: string;
  monthly?: string;
  vcpu: number;
  memoryMb: number;
  diskGb: number;
  gpus?: number;
  gpu?: string;
  storageId?: string;
  storageGb?: number;
  storageLabel?: string;
  projectId?: string;
  currency: string;
};

export type Server = {
  id: string;
  name: string;
  status: string;
  clusterId?: string;
  joinCommand: string;
  address?: string;
  providerId?: string;
  provider?: string;
  providerName?: string;
  clusterName?: string;
  controlPlane?: boolean;
  tofu?: boolean;
  plan?: Plan;
  deploy?: DeployStep[];
  cost?: Cost;
  createdAt?: string;
  // reach is "lost" when the server stopped answering, "gone" when its
  // provider no longer has it.
  reach?: "lost" | "gone";
  lostSince?: string;
  seenAt?: string;
  providerCheckedAt?: string;
  providerError?: string;
  place?: string;
  // hosting is who rents a machine added by hand, and its price.
  hosting?: Hosting;
  sshUser?: string;
};

export type Hosting = {
  // provider is a known provider ("hetzner", "ovh"...) or "other", then named by name.
  provider?: string;
  name?: string;
  price?: string;
  period?: string;
  currency?: string;
};

export type Cost = {
  amount: string;
  currency: string;
  theoretical: boolean;
};

export type InfraEvent = {
  id: string;
  at: string;
  kind: string;
  level: string;
  message: string;
  serverId?: string;
  serverName?: string;
  clusterId?: string;
  clusterName?: string;
  source?: "ui" | "api" | "mcp" | "auto";
  actor?: string;
};

// ApiToken is a personal access token, for an MCP client or another program.
// Its secret, token, comes only in the answer that creates it.
export type ApiToken = {
  id: string;
  name: string;
  role: "read" | "deploy" | "admin";
  user?: string;
  mine: boolean;
  createdAt: string;
  lastUsedAt?: string;
  expiresAt?: string;
  token?: string;
};

export type McpInfo = {
  url: string;
  tools: { name: string; title: string; role: "read" | "deploy" | "admin"; write: boolean; destructive: boolean }[];
};

export type DeployStep = {
  id: string;
  label: string;
  status: string;
  detail?: string;
};

export type Cluster = { id: string; name: string; origin?: string };

export type Gauge = { used: number; total: number };

export type ServerUsage = { id: string; cpu: Gauge; memory: Gauge; disk: Gauge; measured: boolean };

export type ClusterUsage = {
  measured: boolean;
  cpu: Gauge;
  memory: Gauge;
  disk: Gauge;
  servers: ServerUsage[];
};

export type PodRuntime = {
  name: string;
  server: string;
  phase: string;
  reason: string;
  ready: boolean;
  cpu: number;
  memory: number;
  disk: number;
};

export type AppRuntime = {
  measured: boolean;
  status?: string;
  cpu: Gauge;
  memory: Gauge;
  disk: Gauge;
  pods: PodRuntime[];
};

export type ServerPod = PodRuntime & { application: string; appId: string; service: string };

export type ServerRuntime = {
  measured: boolean;
  cpu: Gauge;
  memory: Gauge;
  disk: Gauge;
  pods: ServerPod[];
};

export type AppService = {
  name: string;
  image: string;
  published: boolean;
  disk: boolean;
  replicas?: number;
  // exposed are the ports open to the Internet, such as 21116/udp.
  exposed?: string[];
  // dependsOn names the services this one needs.
  dependsOn?: string[];
};

export type ArgoApp = { name: string; namespace: string; sync: string; health: string };

export type Domain = {
  // service is the public service the name leads to; empty is the main one.
  service?: string;
  hostname: string;
  kind: string;
  status: string;
  zone?: string;
  record?: string;
  detail?: string;
};

export type DnsZone = { name: string; accountId: string; account: string; provider: string };

export type Application = {
  // address is what {{url}} and {{host}} read now: it follows the domains.
  address?: string;
  id: string;
  name: string;
  sourceKind: string;
  source: string;
  destinationKind: string;
  serverId?: string;
  serverName?: string;
  clusterId?: string;
  clusterName?: string;
  hostname: string;
  runStatus?: string;
  replicas?: number;
  variables?: Record<string, string>;
  domains?: Domain[];
  services?: AppService[];
  rollout?: string;
  rolloutDetail?: string;
  runDetail?: string;
  failover?: boolean;
  guarded?: boolean;
  paused?: boolean;
  logo?: string;
};

export type OverviewServer = Server & { usage?: ServerUsage };

export type OverviewPod = {
  name: string;
  appId: string;
  serverId?: string;
  service?: string;
  phase: string;
  reason?: string;
  ready: boolean;
  // cpu in millicores and memory in bytes, from the last reading.
  cpu?: number;
  memory?: number;
};

export type Overview = {
  servers: OverviewServer[];
  apps: Application[];
  pods: OverviewPod[];
};

export type AppSecretApp = { id: string; name: string };

export type AppSecret = {
  id: string;
  name: string;
  keyCount?: number;
  keys?: string[];
  apps: AppSecretApp[];
};

export type CatalogueInput = { key: string; label: string };

export type CatalogueService = {
  name: string;
  image: string;
  published: boolean;
  disk: boolean;
};

export type CatalogueCard = {
  id: string;
  name: string;
  summary: string;
  description: string;
  site: string;
  logo: string;
  category: string;
  keepsFiles: boolean;
  inputs: CatalogueInput[];
  services: CatalogueService[];
  // translations hold the summary and the description in the other languages.
  translations?: Record<string, PackageWords>;
  // categoryWords hold the category in the other languages.
  categoryWords?: Record<string, string>;
  // version is the version of the package in the library.
  version: string;
  changes?: string;
  // community is true for a package the community shares.
  community?: boolean;
};

export type CatalogueGroup = { name: string; translations?: Record<string, string>; articles: CatalogueCard[] };

// LibraryMark tells a package or template taken from the library: its
// version, the newer one offered, and whether the person changed it since.
export type LibraryMark = { id: string; version: string; newer?: string; edited: boolean };

export type CatalogueVersions = {
  name: string;
  image: string;
  tags: string[];
  detail?: string;
};

export type ReleaseService = {
  name: string;
  image: string;
  update?: string;
  tags: string[];
  detail?: string;
};

export type TemplateServer = {
  name: string;
  providerId?: string;
  provider?: string;
  providerName?: string;
  location?: string;
  projectId?: string;
  offerId?: string;
  period?: string;
  storageId?: string;
  storageGb?: number;
  keyIds?: string[];
  keyNames?: string[];
  controlPlane?: boolean;
};

export type TemplateName = { subdomain: string; zone: string };

export type TemplateApp = {
  // catalog is the catalogue article the app comes from.
  catalog?: string;
  // package is the package the app comes from, kept whole; inputs answers
  // its questions.
  package?: Package;
  inputs?: Record<string, string>;
  name: string;
  sourceKind: string;
  source: string;
  replicas?: number;
  variables?: Record<string, string>;
  services?: AppService[];
  names?: TemplateName[];
};

export type TemplateBody = {
  clusterName?: string;
  servers?: TemplateServer[];
  applications?: TemplateApp[];
};

export type Template = { id: string; name: string; body: TemplateBody; createdAt: string; library?: LibraryMark };

export type RunStep = {
  kind: string;
  name: string;
  status: string;
  detail?: string;
  resourceId?: string;
  deploy?: DeployStep[];
};

export type TemplateRun = {
  id: string;
  templateId: string;
  status: string;
  clusterId?: string;
  steps: RunStep[];
  createdAt: string;
};

export type DestructionStep = {
  label: string;
  status: string;
  detail?: string;
};

export type Deployment = {
  id: string;
  kind: string;
  name: string;
  status: string;
  step?: string;
  to: string;
};

export type Destruction = {
  id: string;
  kind: string;
  targetId?: string;
  name: string;
  status: string;
  steps?: DestructionStep[];
  createdAt: string;
};

export type UpdateKind = "app" | "server" | "myinfra" | "library";

// LibraryUpdateDetail is a newer version of a package or template taken
// from the library.
export type LibraryUpdateDetail = { kind: "package" | "template"; id: string; item: string; changes?: string; edited: boolean };

export type UpdateLevel = "patch" | "minor" | "major" | "build" | "security" | "reboot" | "packages";

export type ServiceUpdate = { name: string; image: string; next: string; level: UpdateLevel };

export type ServerUpdateDetail = {
  packages: number;
  security: number;
  reboot: boolean;
  system?: string;
  kernel?: string;
  k3s?: string;
  k3sNext?: string;
};

export type MyInfraUpdateDetail = { url: string; notes: string; published: string; prerelease: boolean };

export type UpdateItem = {
  kind: UpdateKind;
  id: string;
  name: string;
  current: string;
  available: string;
  level: UpdateLevel;
  detail: { services?: ServiceUpdate[] } & Partial<ServerUpdateDetail> & Partial<MyInfraUpdateDetail> & Partial<LibraryUpdateDetail>;
  checkedAt: string;
};

export type VersionView = {
  current: string;
  latest?: string;
  url?: string;
  method: "local" | "compose" | "pod" | "manual";
  canUpdate: boolean;
  reason?: string;
  updating?: string;
  image?: string;
  stoppable: boolean;
};

// QuietUpdate is an update that stops no application: applied with the
// others in one go, or at night.
export type QuietUpdate = { kind: "app" | "server" | "cluster" | "library" | "myinfra"; id: string; name: string; reason: string };

export type QuietResult = QuietUpdate & { error?: string };

export type AutoUpdates = { enabled: boolean; hour: number; lastRun?: string };

export type UpdatesView = {
  updates: UpdateItem[];
  checking: boolean;
  checkedAt?: string;
  version: VersionView;
};

export type ImpactEffect = "none" | "short" | "down";

export type Impact = {
  effect: ImpactEffect;
  apps: { id: string; name: string; effect: ImpactEffect; reason: string }[];
  notes: string[];
};

export type UpdateJobStep = {
  action: "check" | "drain" | "packages" | "k3s" | "reboot" | "ready" | "uncordon" | "settle";
  serverId: string;
  name: string;
  k3s?: string;
  status: "pending" | "running" | "done" | "failed" | "skipped";
  detail?: string;
  canBypassDrain?: boolean;
};

export type UpdateJob = {
  id: string;
  clusterId?: string;
  serverId?: string;
  name: string;
  status: "running" | "failed" | "done" | "cancelled";
  steps: UpdateJobStep[];
  createdAt: string;
  finishedAt?: string;
};

// An application package: the services of an application, with their disks,
// files and variables, as MyInfra reads and writes it in YAML or JSON.
export type PackageInput = { key: string; label: string };

// A volume of its own has a size; one that names disk mounts a disk the
// services of the package share, of the size declared in disks.
export type PackageVolume = { path: string; sizeGi?: number; disk?: string };

export type PackageDisk = { name: string; sizeGi: number };

export type PackageFile = { path: string; content: string };

// expose opens the port to the Internet under that number.
export type PackagePort = { name?: string; port: number; protocol?: "tcp" | "udp"; expose?: number };

export type PackageService = {
  name: string;
  image: string;
  public?: boolean;
  port?: number;
  replicas?: number;
  args?: string[];
  command?: string[];
  ports?: PackagePort[];
  volumes?: PackageVolume[];
  files?: PackageFile[];
  env?: Record<string, string>;
  resources?: { cpu?: string; memory?: string; gpu?: number };
  health?: { http?: string; port?: number };
  dependsOn?: string[];
  // noPort is a service that listens on nothing, such as a worker.
  noPort?: boolean;
};

export type PackageWords = { summary?: string; description?: string };

// PackageAbout presents a package: where it comes from, its logo (as Simple
// Icons names it) and its words in other languages.
export type PackageAbout = { site?: string; logo?: string; description?: string; translations?: Record<string, PackageWords> };

export type Package = {
  type: string;
  version: number;
  name: string;
  summary?: string;
  category?: string;
  inputs?: PackageInput[];
  env?: Record<string, string>;
  services: PackageService[];
  disks?: PackageDisk[];
  about?: PackageAbout;
};

// A problem in a package: where it is (services[1].image) and, from a text,
// its line.
export type PackageProblem = { path: string; line?: number; message: string };

export type PackageRow = {
  id: string;
  name: string;
  logo?: string;
  summary: string;
  category: string;
  services: string[];
  inputs: PackageInput[];
  updatedAt: string;
  package?: Package;
  yaml?: string;
  library?: LibraryMark;
};

// fillAddress shows a value as the application reads it now: {{url}} and
// {{host}} follow its domain at each delivery.
export function fillAddress(value: string, address?: string) {
  if (!address) return value;
  return value.replaceAll("{{url}}", `https://${address}`).replaceAll("{{host}}", address);
}

export function followsAddress(value: string) {
  return value.includes("{{url}}") || value.includes("{{host}}");
}
