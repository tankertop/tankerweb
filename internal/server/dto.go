package server

import (
	"time"

	"github.com/tankertop/tankerweb/internal/cluster"
)

// The DTO layer is the whole contract with the browser. internal/cluster is a
// verbatim fork of tankertop's data layer and is deliberately not touched, so
// everything web-specific — JSON names, derived health, the flags that the TUI
// computed at render time — is computed here instead.

// Frame is one push to the browser: a snapshot plus everything derived from it.
type Frame struct {
	Context     string       `json:"context"`
	CollectedAt time.Time    `json:"collectedAt"`
	MetricsOK   bool         `json:"metricsOK"`
	Docker      bool         `json:"docker"`
	Err         string       `json:"err,omitempty"`
	Namespaces  []string     `json:"namespaces"`
	Totals      Totals       `json:"totals"`
	Nodes       []Node       `json:"nodes"`
	Pods        []Pod        `json:"pods"`
	Services    []Service    `json:"services"`
	Ingresses   []Ingress    `json:"ingresses"`
	NetPols     []NetPol     `json:"netpols"`
	Events      []Event      `json:"events"`
	Topology    Topology     `json:"topology"`
	Cluster     ClusterSpark `json:"cluster"`
}

// Totals is the cluster rollup that heads the dashboard.
type Totals struct {
	CPUUsedMilli  int64 `json:"cpuUsedMilli"`
	CPUAllocMilli int64 `json:"cpuAllocMilli"`
	CPUReqMilli   int64 `json:"cpuReqMilli"`
	MemUsedBytes  int64 `json:"memUsedBytes"`
	MemAllocBytes int64 `json:"memAllocBytes"`
	MemReqBytes   int64 `json:"memReqBytes"`
	Pods          int   `json:"pods"`
	// PodsReady is counted against PodsLive, not against every pod that exists.
	// A cluster running CronJobs or Airflow accumulates hundreds of Completed
	// pods, and counting those as "not ready" reports a perfectly healthy cluster
	// as 57/257 — a false alarm, which is the one thing a dashboard must never
	// raise. Finished work is not broken work.
	PodsLive      int `json:"podsLive"`
	PodsReady     int `json:"podsReady"`
	PodsCompleted int `json:"podsCompleted"`
	PodsPending   int `json:"podsPending"`
	PodsFailed    int `json:"podsFailed"`
	Restarts      int   `json:"restarts"`
	Nodes         int   `json:"nodes"`
	NodesReady    int   `json:"nodesReady"`
	Warnings      int   `json:"warnings"`
	Namespaces    int   `json:"namespaces"`
	Services      int   `json:"services"`
	// Transparency counters — the things you would otherwise never notice.
	Unbounded      int `json:"unbounded"`      // no memory limit
	NearOOM        int `json:"nearOOM"`        // >90% of its memory limit
	UnderRequested int `json:"underRequested"` // using far more than it asked for
	NoRequests     int `json:"noRequests"`     // scheduler is flying blind
	OrphanServices int `json:"orphanServices"` // selects nothing
}

// ClusterSpark carries the rolling history behind the header meters.
type ClusterSpark struct {
	CPUPct []float64 `json:"cpuPct"`
	MemPct []float64 `json:"memPct"`
}

// Node is a cluster node with its saturation already worked out.
type Node struct {
	Name              string    `json:"name"`
	Ready             bool      `json:"ready"`
	CPUCapacityMilli  int64     `json:"cpuCapacityMilli"`
	MemCapacityBytes  int64     `json:"memCapacityBytes"`
	CPUAllocMilli     int64     `json:"cpuAllocMilli"`
	MemAllocBytes     int64     `json:"memAllocBytes"`
	CPUUsedMilli      int64     `json:"cpuUsedMilli"`
	MemUsedBytes      int64     `json:"memUsedBytes"`
	CPUReqMilli       int64     `json:"cpuReqMilli"`
	MemReqBytes       int64     `json:"memReqBytes"`
	PodCount          int       `json:"podCount"`
	PodsCapacity      int       `json:"podsCapacity"`
	EphemeralCapBytes int64     `json:"ephemeralCapBytes"`
	Conditions        []string  `json:"conditions"`
	Load1             float64   `json:"load1"`
	Load5             float64   `json:"load5"`
	Load15            float64   `json:"load15"`
	SwapUsedBytes     int64     `json:"swapUsedBytes"`
	SwapTotalBytes    int64     `json:"swapTotalBytes"`
	CPUPct            float64   `json:"cpuPct"`    // usage / allocatable
	MemPct            float64   `json:"memPct"`    // usage / allocatable
	CPUReqPct         float64   `json:"cpuReqPct"` // committed / allocatable
	MemReqPct         float64   `json:"memReqPct"`
	PodPct            float64   `json:"podPct"` // pod-slot saturation
	// Overcommitted means the scheduler has promised more than the node has:
	// every pod running at its request would exceed allocatable.
	Overcommitted bool      `json:"overcommitted"`
	SparkCPU      []float64 `json:"sparkCpu"`
	SparkMem      []float64 `json:"sparkMem"`
}

// Container is one container inside a pod.
type Container struct {
	Name     string `json:"name"`
	Image    string `json:"image"`
	Ready    bool   `json:"ready"`
	State    string `json:"state"`
	Reason   string `json:"reason"`
	Restarts int32  `json:"restarts"`
	CPUMilli int64  `json:"cpuMilli"`
	MemBytes int64  `json:"memBytes"`
	Env      []Env  `json:"env"`
	EnvFrom  []EnvF `json:"envFrom"`
}

// Env is one declared environment variable. From names an indirect source, so
// the browser can show "DATABASE_URL ← secret db-creds/url" without the value.
type Env struct {
	Name  string `json:"name"`
	Value string `json:"value"`
	From  string `json:"from,omitempty"`
}

// EnvF is a whole ConfigMap/Secret imported with envFrom.
type EnvF struct {
	Kind   string `json:"kind"`
	Name   string `json:"name"`
	Prefix string `json:"prefix,omitempty"`
}

// Pod carries the raw fields plus the judgements the pressure view used to make.
type Pod struct {
	Namespace      string      `json:"namespace"`
	Name           string      `json:"name"`
	Node           string      `json:"node"`
	Phase          string      `json:"phase"`
	Status         string      `json:"status"`
	Ready          int         `json:"ready"`
	Total          int         `json:"total"`
	Restarts       int32       `json:"restarts"`
	AgeSec         float64     `json:"ageSec"`
	CPUMilli       int64       `json:"cpuMilli"`
	MemBytes       int64       `json:"memBytes"`
	PodIP          string      `json:"podIP"`
	HostIP         string      `json:"hostIP"`
	OwnerKind      string      `json:"ownerKind"`
	OwnerName      string      `json:"ownerName"`
	Controller     string      `json:"controller"`
	ContainerPorts []int32     `json:"containerPorts"`
	CPUReqMilli    int64       `json:"cpuReqMilli"`
	CPULimMilli    int64       `json:"cpuLimMilli"`
	MemReqBytes    int64       `json:"memReqBytes"`
	MemLimBytes    int64       `json:"memLimBytes"`
	Containers     []Container `json:"containers"`
	NetRxBytes     int64       `json:"netRxBytes"`
	NetTxBytes     int64       `json:"netTxBytes"`
	PIDs           int         `json:"pids"`

	// Derived. Health is a 0-100 score; Issues explains it in plain language,
	// because a score nobody can account for is worse than no score.
	Health         int       `json:"health"`
	Issues         []string  `json:"issues"`
	Severity       string    `json:"severity"` // ok | warn | crit
	MemHeadroomPct float64   `json:"memHeadroomPct"`
	MemLimitPct    float64   `json:"memLimitPct"`
	CPULimitPct    float64   `json:"cpuLimitPct"`
	Unbounded      bool      `json:"unbounded"`
	NearOOM        bool      `json:"nearOOM"`
	UnderRequested bool      `json:"underRequested"`
	NoRequests     bool      `json:"noRequests"`
	SparkCPU       []float64 `json:"sparkCpu"`
	SparkMem       []float64 `json:"sparkMem"`
}

// Service, Ingress, NetPol, Event mirror the cluster types with JSON names.
type Service struct {
	Namespace string     `json:"namespace"`
	Name      string     `json:"name"`
	Type      string     `json:"type"`
	ClusterIP string     `json:"clusterIP"`
	Ports     []string   `json:"ports"`
	Selector  string     `json:"selector"`
	Endpoints []Endpoint `json:"endpoints"`
	ReadyEPs  int        `json:"readyEndpoints"`
	Orphan    bool       `json:"orphan"` // selects nothing — a silent black hole
}

type Endpoint struct {
	IP      string `json:"ip"`
	PodName string `json:"podName"`
	Ready   bool   `json:"ready"`
}

type Ingress struct {
	Namespace string   `json:"namespace"`
	Name      string   `json:"name"`
	Class     string   `json:"class"`
	Rules     []string `json:"rules"`
	Address   string   `json:"address"`
}

type NetPol struct {
	Namespace   string `json:"namespace"`
	Name        string `json:"name"`
	PodSelector string `json:"podSelector"`
	Ingress     int    `json:"ingress"`
	Egress      int    `json:"egress"`
}

type Event struct {
	Type      string  `json:"type"`
	Reason    string  `json:"reason"`
	Namespace string  `json:"namespace"`
	Object    string  `json:"object"`
	Message   string  `json:"message"`
	Count     int32   `json:"count"`
	AgeSec    float64 `json:"ageSec"`
}

// buildFrame turns a raw cluster snapshot into everything the browser needs.
//
// Every slice below is initialised empty rather than left nil. A nil slice
// marshals to JSON `null`, not `[]`, and `null.filter(...)` is a TypeError that
// takes the whole page down — so a cluster with no ingresses would white-screen
// the browser. Empty is a value; nil is a landmine.
func buildFrame(snap cluster.Snapshot, docker bool, hist *history) Frame {
	f := Frame{
		Context:     snap.Context,
		CollectedAt: snap.CollectedAt,
		MetricsOK:   snap.MetricsOK,
		Docker:      docker,
		Namespaces:  emptyIfNil(snap.Namespaces),
		Nodes:       []Node{},
		Pods:        []Pod{},
		Services:    []Service{},
		Ingresses:   []Ingress{},
		NetPols:     []NetPol{},
		Events:      []Event{},
	}
	if snap.Err != nil {
		f.Err = snap.Err.Error()
	}

	// Pods, with the derived judgements.
	byName := make(map[string]*Pod, len(snap.Pods))
	f.Pods = make([]Pod, 0, len(snap.Pods))
	for i := range snap.Pods {
		p := analysePod(&snap.Pods[i])
		key := p.Namespace + "/" + p.Name
		hist.observePod(key, p.CPUMilli, p.MemBytes)
		p.SparkCPU, p.SparkMem = hist.podSeries(key)
		f.Pods = append(f.Pods, p)
	}
	for i := range f.Pods {
		byName[f.Pods[i].Namespace+"/"+f.Pods[i].Name] = &f.Pods[i]
	}

	// Nodes.
	f.Nodes = make([]Node, 0, len(snap.Nodes))
	for i := range snap.Nodes {
		n := analyseNode(&snap.Nodes[i])
		hist.observeNode(n.Name, n.CPUPct, n.MemPct)
		n.SparkCPU, n.SparkMem = hist.nodeSeries(n.Name)
		f.Nodes = append(f.Nodes, n)
	}

	// Services, with endpoint readiness rolled up.
	for i := range snap.Services {
		s := snap.Services[i]
		sv := Service{
			Namespace: s.Namespace, Name: s.Name, Type: s.Type,
			ClusterIP: s.ClusterIP, Ports: emptyIfNil(s.Ports), Selector: s.Selector,
			Endpoints: []Endpoint{},
		}
		for _, e := range s.Endpoints {
			sv.Endpoints = append(sv.Endpoints, Endpoint{IP: e.IP, PodName: e.PodName, Ready: e.Ready})
			if e.Ready {
				sv.ReadyEPs++
			}
		}
		// A headless/ExternalName service legitimately has no endpoints; a
		// ClusterIP one with a selector and none is a routing black hole.
		sv.Orphan = sv.ReadyEPs == 0 && s.Selector != "<none>" && s.Type != "ExternalName"
		f.Services = append(f.Services, sv)
	}

	for _, i := range snap.Ingresses {
		f.Ingresses = append(f.Ingresses, Ingress{
			Namespace: i.Namespace, Name: i.Name, Class: i.Class,
			Rules: emptyIfNil(i.Rules), Address: i.Address,
		})
	}
	for _, n := range snap.NetPols {
		f.NetPols = append(f.NetPols, NetPol{
			Namespace: n.Namespace, Name: n.Name, PodSelector: n.PodSelector,
			Ingress: n.Ingress, Egress: n.Egress,
		})
	}
	for _, e := range snap.Events {
		f.Events = append(f.Events, Event{
			Type: e.Type, Reason: e.Reason, Namespace: e.Namespace, Object: e.Object,
			Message: e.Message, Count: e.Count, AgeSec: e.Age.Seconds(),
		})
	}

	f.Totals = rollup(&f)
	hist.observeCluster(pct(f.Totals.CPUUsedMilli, f.Totals.CPUAllocMilli), pct(f.Totals.MemUsedBytes, f.Totals.MemAllocBytes))
	f.Cluster.CPUPct, f.Cluster.MemPct = hist.clusterSeries()
	f.Topology = buildTopology(&f)
	return f
}

// analysePod scores a pod and, more importantly, says why. The rules mirror
// tankertop's pressure view (4): unbounded, under-requested, near-OOM.
func analysePod(p *cluster.PodInfo) Pod {
	out := Pod{
		Namespace: p.Namespace, Name: p.Name, Node: p.Node, Phase: p.Phase,
		Status: p.Status, Ready: p.Ready, Total: p.Total, Restarts: p.Restarts,
		AgeSec: p.Age.Seconds(), CPUMilli: p.CPUMilli, MemBytes: p.MemBytes,
		PodIP: p.PodIP, HostIP: p.HostIP, OwnerKind: p.OwnerKind, OwnerName: p.OwnerName,
		Controller: p.Controller, ContainerPorts: emptyIfNil(p.ContainerPorts),
		CPUReqMilli: p.CPUReqMilli, CPULimMilli: p.CPULimMilli,
		MemReqBytes: p.MemReqBytes, MemLimBytes: p.MemLimBytes,
		NetRxBytes: p.NetRxBytes, NetTxBytes: p.NetTxBytes, PIDs: p.PIDs,
		Issues:     []string{},
		Containers: []Container{},
	}
	for _, c := range p.Containers {
		cc := Container{
			Name: c.Name, Image: c.Image, Ready: c.Ready, State: c.State,
			Reason: c.Reason, Restarts: c.Restarts, CPUMilli: c.CPUMilli, MemBytes: c.MemBytes,
			Env: []Env{}, EnvFrom: []EnvF{},
		}
		for _, e := range c.Env {
			cc.Env = append(cc.Env, Env{Name: e.Name, Value: e.Value, From: e.From})
		}
		for _, e := range c.EnvFrom {
			cc.EnvFrom = append(cc.EnvFrom, EnvF{Kind: e.Kind, Name: e.Name, Prefix: e.Prefix})
		}
		out.Containers = append(out.Containers, cc)
	}

	health := 100
	terminal := p.Status == "Completed" || p.Status == "Succeeded"

	if p.MemLimBytes > 0 {
		out.MemLimitPct = pct(p.MemBytes, p.MemLimBytes)
		out.MemHeadroomPct = 100 - out.MemLimitPct
		if out.MemLimitPct >= 90 {
			out.NearOOM = true
			out.Issues = append(out.Issues, "within 10% of its memory limit — the kernel OOM-kills it if it crosses")
			health -= 30
		}
	} else if !terminal {
		out.Unbounded = true
		out.MemHeadroomPct = 100
		out.Issues = append(out.Issues, "no memory limit — it can consume the whole node")
		health -= 10
	}
	if p.CPULimMilli > 0 {
		out.CPULimitPct = pct(p.CPUMilli, p.CPULimMilli)
	}
	if p.MemReqBytes == 0 && p.CPUReqMilli == 0 && !terminal {
		out.NoRequests = true
		out.Issues = append(out.Issues, "no resource requests — the scheduler is placing it blind")
		health -= 10
	}
	// Using well over what it reserved: it only fits by luck, and is first to be
	// evicted when the node fills up.
	if p.MemReqBytes > 0 && p.MemBytes > p.MemReqBytes*3/2 {
		out.UnderRequested = true
		out.Issues = append(out.Issues, "using far more memory than it requested — first to be evicted under pressure")
		health -= 15
	}

	switch {
	case p.Status == "CrashLoopBackOff":
		out.Issues = append(out.Issues, "crash-looping — check the previous container's logs")
		health -= 60
	case p.Status == "ImagePullBackOff" || p.Status == "ErrImagePull":
		out.Issues = append(out.Issues, "cannot pull its image")
		health -= 60
	case p.Status == "OOMKilled":
		out.Issues = append(out.Issues, "killed for exceeding its memory limit")
		health -= 60
	case p.Status == "Error" || p.Status == "Failed":
		out.Issues = append(out.Issues, "terminated with an error")
		health -= 50
	case p.Status == "Pending":
		out.Issues = append(out.Issues, "unscheduled — no node accepted it")
		health -= 40
	}
	if p.Ready < p.Total && !terminal {
		out.Issues = append(out.Issues, "not all containers are ready")
		health -= 20
	}
	if p.Restarts > 0 && !terminal {
		out.Issues = append(out.Issues, plural(int(p.Restarts), "restart"))
		health -= min(int(p.Restarts)*3, 20)
	}

	if terminal {
		// A pod that ran to completion is not unhealthy — it is done. Scoring a
		// finished Job as "critical" would bury the pods that are actually broken.
		health = 100
		out.Issues = []string{}
	}
	out.Health = clamp(health, 0, 100)
	switch {
	case out.Health < 50:
		out.Severity = "crit"
	case out.Health < 85:
		out.Severity = "warn"
	default:
		out.Severity = "ok"
	}
	return out
}

func analyseNode(n *cluster.NodeInfo) Node {
	out := Node{
		Name: n.Name, Ready: n.Ready,
		CPUCapacityMilli: n.CPUCapacityMilli, MemCapacityBytes: n.MemCapacityBytes,
		CPUAllocMilli: n.CPUAllocMilli, MemAllocBytes: n.MemAllocBytes,
		CPUUsedMilli: n.CPUUsedMilli, MemUsedBytes: n.MemUsedBytes,
		CPUReqMilli: n.CPUReqMilli, MemReqBytes: n.MemReqBytes,
		PodCount: n.PodCount, PodsCapacity: n.PodsCapacity,
		EphemeralCapBytes: n.EphemeralCapBytes, Conditions: n.Conditions,
		Load1: n.Load1, Load5: n.Load5, Load15: n.Load15,
		SwapUsedBytes: n.SwapUsedBytes, SwapTotalBytes: n.SwapTotalBytes,
	}
	out.CPUPct = pct(n.CPUUsedMilli, n.CPUAllocMilli)
	out.MemPct = pct(n.MemUsedBytes, n.MemAllocBytes)
	out.CPUReqPct = pct(n.CPUReqMilli, n.CPUAllocMilli)
	out.MemReqPct = pct(n.MemReqBytes, n.MemAllocBytes)
	out.PodPct = pct(int64(n.PodCount), int64(n.PodsCapacity))
	out.Overcommitted = out.CPUReqPct > 100 || out.MemReqPct > 100
	if out.Conditions == nil {
		out.Conditions = []string{}
	}
	return out
}

func rollup(f *Frame) Totals {
	t := Totals{
		Nodes:      len(f.Nodes),
		Pods:       len(f.Pods),
		Namespaces: len(f.Namespaces),
		Services:   len(f.Services),
	}
	for i := range f.Nodes {
		n := &f.Nodes[i]
		t.CPUUsedMilli += n.CPUUsedMilli
		t.CPUAllocMilli += n.CPUAllocMilli
		t.CPUReqMilli += n.CPUReqMilli
		t.MemUsedBytes += n.MemUsedBytes
		t.MemAllocBytes += n.MemAllocBytes
		t.MemReqBytes += n.MemReqBytes
		if n.Ready {
			t.NodesReady++
		}
	}
	for i := range f.Pods {
		p := &f.Pods[i]
		t.Restarts += int(p.Restarts)

		if p.Status == "Completed" || p.Status == "Succeeded" {
			t.PodsCompleted++
		} else {
			t.PodsLive++
			if p.Ready == p.Total && p.Total > 0 {
				t.PodsReady++
			}
		}
		switch p.Phase {
		case "Pending":
			t.PodsPending++
		case "Failed":
			t.PodsFailed++
		}
		if p.Unbounded {
			t.Unbounded++
		}
		if p.NearOOM {
			t.NearOOM++
		}
		if p.UnderRequested {
			t.UnderRequested++
		}
		if p.NoRequests {
			t.NoRequests++
		}
	}
	for i := range f.Services {
		if f.Services[i].Orphan {
			t.OrphanServices++
		}
	}
	for i := range f.Events {
		if f.Events[i].Type == "Warning" {
			t.Warnings++
		}
	}
	return t
}

// emptyIfNil returns a non-nil slice, so it encodes as `[]` and never as `null`.
func emptyIfNil[S ~[]E, E any](s S) S {
	if s == nil {
		return S{}
	}
	return s
}

func pct(used, total int64) float64 {
	if total <= 0 {
		return 0
	}
	return float64(used) / float64(total) * 100
}

func clamp(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func plural(n int, word string) string {
	s := itoa(n) + " " + word
	if n != 1 {
		s += "s"
	}
	return s
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var b [20]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		b[i] = '-'
	}
	return string(b[i:])
}
