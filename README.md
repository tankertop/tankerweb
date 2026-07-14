<div align="center">

# tankerweb

**A browser dashboard for Kubernetes and Docker with the information density of a terminal.**

The cluster view from [tankertop](https://github.com/tankertop/tankertop), without the TUI.

[![experimental](https://img.shields.io/badge/status-experimental-orange?style=flat-square)](#status-experimental)
[![read-only](https://img.shields.io/badge/cluster%20access-read--only-blue?style=flat-square)](#it-is-read-only)
[![go](https://img.shields.io/badge/go-1.26-00ADD8?style=flat-square&logo=go&logoColor=white)](go.mod)
[![license](https://img.shields.io/badge/license-MIT-green?style=flat-square)](LICENSE)

![tankerweb](docs/demo.gif)

</div>

---

## Status: experimental

**This is new, it is a spike, and it will change.** It has been driven against real
clusters and a synthetic one, but it has no releases, no versioned API, no test
suite beyond the inherited data layer, and no stability promises whatsoever. The
flags, the layout and the JSON on the wire are all fair game to change without
notice.

Point it at production if you like — it is **read-only** and cannot mutate
anything — but do not build anything on top of it yet.

---

## What it is for

tankerweb is built for **full transparency of a cluster**: it shows you the things
a cluster will never volunteer.

- Which pods have **no memory limit** and can take a node down with them.
- Which are **one spike away from being OOM-killed**.
- Which are **using far more than they reserved** and will be evicted first when a
  node fills up.
- Which services are **routing traffic into nothing** — the "site is 503 and every
  dashboard is green" case.
- Where the request path from a hostname **actually ends up**.

It is a single static binary. The front end is compiled into it: no node, no npm,
no runtime dependencies, nothing to deploy into the cluster.

```sh
tankerweb --demo     # a synthetic cluster — no kubeconfig needed
tankerweb            # your current kubeconfig context
tankerweb --open     # …and open a browser
```

Then visit <http://127.0.0.1:8080>.

## It is read-only

tankertop can delete pods, restart workloads, scale deployments and open a shell.
tankerweb **cannot** — the mutating half of the data layer is simply never routed.
A terminal is a thing one person sits at; a URL is a thing anyone on the network
can open, and the blast radius is not comparable. So this is a tool you can leave
running on a wall screen and point at production.

It also has **no authentication of its own**, and binds to `127.0.0.1` for exactly
that reason. If you bind it to `0.0.0.0` it says so, loudly: anyone who can reach
the port can read your pods, logs and environment variables. Put it behind a proxy
that authenticates.

---

## The views

### `1` topology — where does traffic actually go

Ingress → service → workload → node. **Left to right is the request path**, so
"where does traffic for this hostname end up" is a line you can follow with a
finger. A red dashed edge is a route into something with nothing ready behind it.

The problem with cluster graphs is that a real cluster has 150 objects, and a
picture of 150 boxes is a picture of a haystack. Drawing them in a circle does not
help; it is still 150 boxes. So **a namespace is one box until you click it** —
carrying its workload count, pod readiness, CPU and worst severity, which is
everything you need in order to decide whether to look inside.

![topology](docs/topology.png)

Click one and it unfolds, while the rest stay folded. `c` collapses everything
again. It is the tree view's fold trick applied to a graph, and it keeps the same
promise: **folding hides detail, never information.**

![topology expanded](docs/topology-expanded.png)

### `3` map — who is eating the cluster

Every running pod as one cell. **Area** is what it consumes, **colour** is how it
is doing. The pod eating your node is physically the biggest thing on the screen:
no sorting, no scrolling, no ranking required. Switch area between memory and CPU,
and colour between health, % of memory limit, and CPU.

![map](docs/map.png)

### `2` workloads — the whole cluster, folded

namespace ▸ workload ▸ pod, with running totals on **every** header. Fold it all
(`N`) and a 250-pod cluster is one screen that still shows every number.

Each row carries a CPU sparkline, a memory sparkline, and a memory-against-limit
bar with a tick where its *request* sits.

![workloads](docs/workloads.png)

### `4` pressure — what breaks next

Ranked by memory headroom. A pod at 100% of its limit is OOM-killed by the kernel;
a pod with no limit can take the node down with it; a pod using far more than it
requested only fits by luck, and is first out when the node fills up.

![pressure](docs/pressure.png)

### `5` network — and the double environment pane

Services and the pods **actually** behind them, ingress routes, policies. A service
with no ready endpoints is called out as a black hole rather than listed as fine.

The detail pane shows a container's environment **twice**: what the pod spec
*declares* — with indirect values naming their source, `DATABASE_URL ← secret
db-creds/url`, rather than resolving them — and what the process *actually sees*,
read with `env` inside the container. The gap between the two is where the bug
usually is.

![network](docs/network.png)

### Logs, YAML, events, filesystem

Per pod, one click away — including **previous-container logs**, which answer the
only question that matters about a `CrashLoopBackOff`: what did it say on the way
down?

![logs](docs/logs.png)

### Themes

Five dark schemes on true black, plus a light one. `T` cycles; the choice is
remembered.

![light](docs/light.png)

---

## How to read it

The density comes from a handful of ideas carried over from tankertop, and they
are worth knowing:

- **Sparklines encode two facts at once.** The *shape* is scaled to that row's own
  range, so even a pod idling at 3m CPU shows its trend; the *colour* is scaled to
  the busiest pod on screen, so a red line is genuinely busy. Shape tells you what
  is **changing**, colour tells you what is **big** — one glance down the column
  answers both.
- **Meters always show the whole green→red ramp.** The bright part is where you
  are; the ghost ahead of it is how much room is left. The tick is what was
  *requested* — when the fill runs past the tick, something is using more than it
  reserved.
- **`used / req / limit`, everywhere.** A limit of `∞` means none is set. Requests
  are what the scheduler believes; usage is the truth; the gap between them is
  every capacity surprise you have ever had.
- **An unknown pod status is red, never green.** A state we do not recognise is not
  a state we should reassure you about.
- **Finished work is not broken work.** Pods that ran to completion are counted
  separately, never as "not ready". A cluster running Airflow or CronJobs
  accumulates hundreds of them, and reporting those as failures is a false alarm —
  which is the one thing a dashboard must never raise.

Every view is addressable, so a link is a thing you can paste into an incident
channel:

```
/#pressure
/?pod=default/web-abc&tab=logs
/?expand=services#topology
/?filter=airflow&theme=light#map
```

---

## Flags

Same surface as tankertop, so `--demo`, `--ssh` and `--docker` behave identically.

| flag | default | meaning |
|---|---|---|
| `--addr` | `127.0.0.1:8080` | address to listen on |
| `--open` | off | open a browser once it is up |
| `--kubeconfig` | `$KUBECONFIG` or `~/.kube/config` | kubeconfig path |
| `--namespace` | all | limit to one namespace |
| `--interval` | `2s` | how often to poll the cluster |
| `--demo` | off | serve a synthetic cluster — no kubeconfig needed |
| `--ssh` | off | monitor `[user@]host` over an SSH tunnel; installs nothing there |
| `--ssh-opt` | — | extra argument passed to `ssh` (repeatable), e.g. `-J bastion` |
| `--docker` | off | monitor a container engine instead of Kubernetes |
| `--docker-bin` | `docker` | `docker` / `podman` / `nerdctl` |

**A remote cluster over SSH**, with nothing installed on the node — it reads the
kubeconfig over SSH and tunnels to the API server, so only port 22 has to be
reachable and the API port can stay firewalled:

```sh
tankerweb --ssh user@node
```

**A container host** instead of Kubernetes — a container is a pod, its Compose
project is the namespace, its Compose service is the workload:

```sh
tankerweb --docker
```

## Build

There are no releases yet. Build it:

```sh
git clone https://github.com/tankertop/tankerweb && cd tankerweb
make build      # ./tankerweb, with the front end embedded
make run        # build and serve the demo cluster
make test
```

Go ≥ the version in `go.mod`. There is **no front-end build step**: the browser
loads the ES modules in `internal/server/web/` directly, and `go:embed` compiles
them into the binary.

## Architecture

```
browser  ──SSE(frame JSON, every 2s)──▶  Go server  ──client-go──▶  cluster
   ▲                                          │
   └── GET /api/logs|yaml|env|events|fs|file ─┘
```

- **`internal/cluster/`** — the data layer, a *verbatim fork of tankertop's*. It has
  no TUI dependency of any kind, which is why this is a swap of the presentation
  layer rather than a rewrite — and why `--demo`, `--ssh` and `--docker` came along
  for free.
- **`internal/server/`** — polls **once**, regardless of how many browsers are
  watching (twenty tabs must not mean twenty times the load on the API server),
  keeps the history ring-buffers **server-side** so a page reload does not wipe the
  graphs, derives the health scores and pressure flags, projects the topology
  graph, and pushes each complete frame over Server-Sent Events.
- **`internal/server/web/`** — the front end. Hand-written ES modules and canvas, no
  framework and no dependencies, in keeping with the single-binary philosophy.

Everything a container emits — logs, environment, file listings, file contents — is
stripped of ANSI escapes and control bytes on the way out (`sanitize.go`) and only
ever inserted with `textContent`, never `innerHTML`. A hostile container should not
be able to repaint your dashboard.

## License

MIT — see [LICENSE](LICENSE).
