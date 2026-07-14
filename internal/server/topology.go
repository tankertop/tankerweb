package server

import (
	"math"
	"sort"
	"strings"
)

// The topology graph is the thing the TUI could only ever print as text (it
// emitted a Mermaid diagram you had to copy elsewhere to look at). The relation
// chain — Ingress → Service → Pod → Node — is already fully stitched together by
// the collector: ingress rules name their service, endpoints name their pods,
// and every pod names its node and its controller. So this is a projection of
// data we already have, not new API calls.
//
// The graph is built at *workload* granularity, not pod: a 200-pod Deployment is
// one node carrying "200 pods, 197 ready". A cluster's shape is its workloads;
// drawing every pod is what makes these diagrams useless above toy size. Pods
// stay reachable underneath — each workload node carries its pod keys, so the
// browser can expand one on demand.

// Topology is a graph the browser can lay out and draw.
type Topology struct {
	Nodes []GraphNode `json:"nodes"`
	Edges []GraphEdge `json:"edges"`
}

// GraphNode is one vertex: an ingress, service, workload, or cluster node.
type GraphNode struct {
	ID        string   `json:"id"`
	Kind      string   `json:"kind"` // ingress | service | workload | node
	Name      string   `json:"name"`
	Namespace string   `json:"namespace,omitempty"`
	Severity  string   `json:"severity"` // ok | warn | crit
	Detail    string   `json:"detail"`   // the one line shown under the label
	CPUMilli  int64    `json:"cpuMilli"`
	MemBytes  int64    `json:"memBytes"`
	Pods      int      `json:"pods"`
	Ready     int      `json:"ready"`
	Issues    []string `json:"issues,omitempty"`
	PodKeys   []string `json:"podKeys,omitempty"` // ns/name, for drill-down
	// Load drives the bar drawn inside the box, 0..1. It means different things
	// per kind, and deliberately so: for a cluster node it is real utilisation
	// (usage against allocatable), because a node has a capacity to be measured
	// against. A workload has no such ceiling, so there it is the workload's
	// share of the busiest workload — which turns the column into a heatmap of
	// where the cluster's CPU actually goes.
	Load float64 `json:"load"`
}

// GraphEdge connects two vertices. Kind drives the line style: a route is a
// solid arrow, a selection is dashed, scheduling is a faint tether.
type GraphEdge struct {
	From string `json:"from"`
	To   string `json:"to"`
	Kind string `json:"kind"` // route | select | schedule
	// Broken marks an edge that exists in intent but not in fact — an ingress
	// pointing at a service that has no ready backends. These are the edges you
	// actually want to see, so they are drawn red rather than hidden.
	Broken bool `json:"broken,omitempty"`
}

func nodeID(name string) string      { return "node/" + name }
func svcID(ns, name string) string   { return "svc/" + ns + "/" + name }
func ingID(ns, name string) string   { return "ing/" + ns + "/" + name }
func wlID(ns, ctrl string) string    { return "wl/" + ns + "/" + ctrl }
func podKey(ns, name string) string  { return ns + "/" + name }

// buildTopology projects a frame into the graph.
func buildTopology(f *Frame) Topology {
	t := Topology{Nodes: []GraphNode{}, Edges: []GraphEdge{}}

	// 1. Workloads: fold pods into the controller that owns them.
	type wl struct {
		ns, ctrl           string
		pods, ready        int
		cpu, mem           int64
		crit, warn         int
		nodes              map[string]bool
		keys               []string
		issues             map[string]bool
	}
	wls := map[string]*wl{}
	podToWL := map[string]string{} // ns/pod -> workload id

	for i := range f.Pods {
		p := &f.Pods[i]

		// Completed pods are history, not topology. A cluster running Airflow or
		// CronJobs accumulates hundreds of finished Job pods, and each one would
		// otherwise become its own workload box — burying the ~30 things that are
		// actually running under 200 that already finished. They are still fully
		// visible in the workloads and pressure views; they are just not part of
		// "what is running and how traffic reaches it", which is what this graph
		// answers.
		if p.Status == "Completed" || p.Status == "Succeeded" {
			continue
		}

		id := wlID(p.Namespace, p.Controller)
		w := wls[id]
		if w == nil {
			w = &wl{ns: p.Namespace, ctrl: p.Controller, nodes: map[string]bool{}, issues: map[string]bool{}}
			wls[id] = w
		}
		w.pods++
		if p.Ready == p.Total && p.Total > 0 {
			w.ready++
		}
		w.cpu += p.CPUMilli
		w.mem += p.MemBytes
		switch p.Severity {
		case "crit":
			w.crit++
		case "warn":
			w.warn++
		}
		for _, is := range p.Issues {
			w.issues[is] = true
		}
		if p.Node != "" {
			w.nodes[p.Node] = true
		}
		key := podKey(p.Namespace, p.Name)
		w.keys = append(w.keys, key)
		podToWL[key] = id
	}

	// The busiest workload sets the scale for every workload's load bar, so the
	// bars are comparable with each other rather than with an arbitrary ceiling.
	var maxWLCPU int64 = 1
	for _, w := range wls {
		if w.cpu > maxWLCPU {
			maxWLCPU = w.cpu
		}
	}

	for id, w := range wls {
		sev := "ok"
		switch {
		case w.crit > 0:
			sev = "crit"
		case w.warn > 0:
			sev = "warn"
		}
		issues := make([]string, 0, len(w.issues))
		for is := range w.issues {
			issues = append(issues, is)
		}
		sort.Strings(issues)
		t.Nodes = append(t.Nodes, GraphNode{
			ID: id, Kind: "workload", Name: w.ctrl, Namespace: w.ns, Severity: sev,
			Detail:   itoa(w.ready) + "/" + itoa(w.pods) + " ready",
			CPUMilli: w.cpu, MemBytes: w.mem, Pods: w.pods, Ready: w.ready,
			Issues: issues, PodKeys: w.keys,
			Load:   float64(w.cpu) / float64(maxWLCPU),
		})
		// Every workload is tethered to the node(s) its pods landed on.
		for n := range w.nodes {
			t.Edges = append(t.Edges, GraphEdge{From: id, To: nodeID(n), Kind: "schedule"})
		}
	}

	// 2. Cluster nodes.
	for i := range f.Nodes {
		n := &f.Nodes[i]
		sev := "ok"
		var issues []string
		if !n.Ready {
			sev = "crit"
			issues = append(issues, "node is not Ready")
		}
		if len(n.Conditions) > 0 {
			sev = "crit"
			issues = append(issues, "under "+strings.Join(n.Conditions, ", "))
		}
		if n.Overcommitted && sev == "ok" {
			sev = "warn"
			issues = append(issues, "requests exceed allocatable — pods only fit because they are not all using what they reserved")
		}
		if (n.CPUPct > 85 || n.MemPct > 85) && sev == "ok" {
			sev = "warn"
			issues = append(issues, "running hot")
		}
		t.Nodes = append(t.Nodes, GraphNode{
			ID: nodeID(n.Name), Kind: "node", Name: n.Name, Severity: sev,
			Detail:   "cpu " + pctStr(n.CPUPct) + " · mem " + pctStr(n.MemPct) + " · " + itoa(n.PodCount) + " pods",
			CPUMilli: n.CPUUsedMilli, MemBytes: n.MemUsedBytes, Pods: n.PodCount,
			Issues:   issues,
			// A node's bar is its real saturation — the worse of CPU and memory,
			// since either one filling up is what stops pods scheduling.
			Load: math.Max(n.CPUPct, n.MemPct) / 100,
		})
	}

	// 3. Services, wired to the workloads behind their endpoints. A service is
	//    joined to a workload when any of its endpoints resolves to one of that
	//    workload's pods — which is the real, observed routing, not the label
	//    selector's intent. The two differ exactly when something is broken.
	for i := range f.Services {
		s := &f.Services[i]
		id := svcID(s.Namespace, s.Name)
		sev := "ok"
		var issues []string
		if s.Orphan {
			sev = "crit"
			issues = append(issues, "selects "+s.Selector+" but nothing ready is backing it — traffic here is black-holed")
		}
		detail := s.Type + " · " + itoa(s.ReadyEPs) + " endpoints"
		if len(s.Ports) > 0 {
			detail = s.Type + " · " + strings.Join(s.Ports, ",") + " · " + itoa(s.ReadyEPs) + " eps"
		}
		t.Nodes = append(t.Nodes, GraphNode{
			ID: id, Kind: "service", Name: s.Name, Namespace: s.Namespace,
			Severity: sev, Detail: detail, Ready: s.ReadyEPs, Issues: issues,
		})

		targets := map[string]bool{} // workload ids this service actually reaches
		anyReady := map[string]bool{}
		for _, ep := range s.Endpoints {
			if ep.PodName == "" {
				continue
			}
			if w, ok := podToWL[podKey(s.Namespace, ep.PodName)]; ok {
				targets[w] = true
				if ep.Ready {
					anyReady[w] = true
				}
			}
		}
		for w := range targets {
			t.Edges = append(t.Edges, GraphEdge{
				From: id, To: w, Kind: "select", Broken: !anyReady[w],
			})
		}
	}

	// 4. Ingresses → services. The rule strings are built by the collector as
	//    "host/path → svc:port", so the service name is the token after the arrow
	//    and before the colon.
	for i := range f.Ingresses {
		ing := &f.Ingresses[i]
		id := ingID(ing.Namespace, ing.Name)
		detail := "external HTTP"
		if ing.Address != "" {
			detail = ing.Address
		}
		if ing.Class != "" {
			detail += " · " + ing.Class
		}
		sev := "ok"
		var issues []string
		if ing.Address == "" {
			sev = "warn"
			issues = append(issues, "no address assigned — the ingress controller has not programmed it")
		}

		hit := map[string]bool{}
		for _, rule := range ing.Rules {
			svc := serviceFromRule(rule)
			if svc == "" {
				continue
			}
			sid := svcID(ing.Namespace, svc)
			if hit[sid] {
				continue
			}
			hit[sid] = true
			// An ingress route to a service with no ready backends is the classic
			// "my site is 503 and nothing looks wrong" — mark it broken.
			broken := true
			for j := range f.Services {
				s := &f.Services[j]
				if s.Namespace == ing.Namespace && s.Name == svc {
					broken = s.ReadyEPs == 0
					break
				}
			}
			t.Edges = append(t.Edges, GraphEdge{From: id, To: sid, Kind: "route", Broken: broken})
			if broken {
				sev = "crit"
			}
		}
		if sev == "crit" && len(issues) == 0 {
			issues = append(issues, "routes to a service with no ready backends — this hostname is serving errors")
		}
		t.Nodes = append(t.Nodes, GraphNode{
			ID: id, Kind: "ingress", Name: ing.Name, Namespace: ing.Namespace,
			Severity: sev, Detail: detail, Issues: issues,
		})
	}

	sort.Slice(t.Nodes, func(i, j int) bool { return t.Nodes[i].ID < t.Nodes[j].ID })
	sort.Slice(t.Edges, func(i, j int) bool {
		if t.Edges[i].From != t.Edges[j].From {
			return t.Edges[i].From < t.Edges[j].From
		}
		return t.Edges[i].To < t.Edges[j].To
	})
	return t
}

// serviceFromRule pulls the service name out of a collector-formatted rule,
// "example.com/api → api-svc:8080" -> "api-svc".
func serviceFromRule(rule string) string {
	i := strings.Index(rule, "→")
	if i < 0 {
		return ""
	}
	tail := strings.TrimSpace(rule[i+len("→"):])
	if tail == "" {
		return ""
	}
	if c := strings.LastIndex(tail, ":"); c > 0 {
		tail = tail[:c]
	}
	return strings.TrimSpace(tail)
}

func pctStr(p float64) string {
	return itoa(int(p+0.5)) + "%"
}
