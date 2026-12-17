{{/* Resource names are fixed (catalyx-*): one install per cluster, in its own namespace (D59). */}}

{{- define "obs.labels" -}}
app.kubernetes.io/part-of: catalyx-observability
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- with .Values.commonLabels }}
{{ toYaml . }}
{{- end }}
{{- end -}}

{{/* Pod selector. Usage: include "obs.select" "catalyx-loki" */}}
{{- define "obs.select" -}}
app.kubernetes.io/name: {{ . }}
{{- end -}}

{{/* Pod template metadata. Usage: include "obs.podMeta" (dict "root" $ "name" "catalyx-loki" "port" 3100 "path" "/metrics" "annotations" (dict ...)) */}}
{{- define "obs.podMeta" -}}
labels:
  {{- include "obs.select" .name | nindent 2 }}
  app.kubernetes.io/part-of: catalyx-observability
  {{- with .root.Values.commonLabels }}
  {{- toYaml . | nindent 2 }}
  {{- end }}
annotations:
  {{- with .port }}
  prometheus.io/scrape: "true"
  prometheus.io/port: {{ . | quote }}
  prometheus.io/path: {{ $.path | quote }}
  {{- end }}
  {{- with .annotations }}
  {{- toYaml . | nindent 2 }}
  {{- end }}
{{- end -}}

{{- define "obs.secretName" -}}
{{- .Values.passwords.existingSecret | default "catalyx-observability-secrets" -}}
{{- end -}}

{{/* Pull secrets and scheduling. A pod that reads the Kubernetes API says so with "token". */}}
{{- define "obs.podCommon" -}}
automountServiceAccountToken: {{ .token | default false }}
{{- with .root.Values.imagePullSecrets }}
imagePullSecrets: {{- toYaml . | nindent 2 }}
{{- end }}
{{- if .daemon }}
{{- with .root.Values.daemonSetTolerations }}
tolerations: {{- toYaml . | nindent 2 }}
{{- end }}
{{- else }}
{{- with .root.Values.nodeSelector }}
nodeSelector: {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .root.Values.tolerations }}
tolerations: {{- toYaml . | nindent 2 }}
{{- end }}
{{- end }}
{{- end -}}

{{/* Pod security for the ordinary pods: no fixed UID (OpenShift restricted-v2 assigns one). */}}
{{- define "obs.podSecurity" -}}
securityContext:
  runAsNonRoot: true
  seccompProfile: { type: RuntimeDefault }
  {{- with .Values.podSecurityContext }}
  {{- toYaml . | nindent 2 }}
  {{- end }}
{{- end -}}

{{- define "obs.containerSecurity" -}}
securityContext:
  allowPrivilegeEscalation: false
  readOnlyRootFilesystem: true
  capabilities: { drop: [ALL] }
{{- end -}}

{{/* On OpenShift, lets a ServiceAccount use an SCC (a RoleBinding to the SCC's ClusterRole; elsewhere the
ClusterRole does not exist and the binding does nothing). Usage: include "obs.scc" (dict "root" $ "sa" "catalyx-fluent-bit" "scc" "privileged") */}}
{{- define "obs.scc" -}}
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: {{ .sa }}-scc-{{ .scc }}
  labels: {{- include "obs.labels" .root | nindent 4 }}
roleRef: { apiGroup: rbac.authorization.k8s.io, kind: ClusterRole, name: "system:openshift:scc:{{ .scc }}" }
subjects:
  - { kind: ServiceAccount, name: {{ .sa }}, namespace: {{ .root.Release.Namespace }} }
{{- end -}}

{{/* Catalyx's namespace: this chart's namespace without -observability (D69). */}}
{{- define "obs.platform" -}}
{{- if not (hasSuffix "-observability" .Release.Namespace) -}}
{{- fail (printf "install observability in <Catalyx namespace>-observability (e.g. -n ai-platform-poc-observability), not %s" .Release.Namespace) -}}
{{- end -}}
{{- trimSuffix "-observability" .Release.Namespace -}}
{{- end -}}

{{- define "obs.keycloakUrl" -}}
http://catalyx-keycloak.{{ include "obs.platform" . }}.svc.cluster.local:8080
{{- end -}}

{{/* The watched namespaces, as a regular expression: Catalyx's, those that start with it and a dash, Kubeflow's two. */}}
{{- define "obs.namespaces" -}}
{{ include "obs.platform" . }}(-.+)?|kubeflow|oauth2-proxy
{{- end -}}

{{- define "obs.validate" -}}
{{- $_ := include "obs.platform" . -}}
{{- if not .Values.hosts.grafana -}}
{{- fail "set the cluster's hostname: --set hosts.grafana=grafana-ai-platform-poc.<apps-domain>" -}}
{{- end -}}
{{- with .Values.alertmanager.email -}}
{{- if and .to (not (and .from .smarthost)) -}}
{{- fail "alertmanager.email.to needs alertmanager.email.from and alertmanager.email.smarthost" -}}
{{- end -}}
{{- end -}}
{{- if and .Values.alertmanager.teams.enabled (not .Values.passwords.existingSecret) (not .Values.passwords.teamsWebhookUrl) -}}
{{- fail "alertmanager.teams.enabled needs passwords.teamsWebhookUrl (the channel's webhook)" -}}
{{- end -}}
{{- with .Values.passwords.existingSecret -}}
{{- $s := lookup "v1" "Secret" $.Release.Namespace . -}}
{{- if $s -}}
{{- $keys := list "grafana-admin-password" -}}
{{- if $.Values.hosts.identity }}{{ $keys = append $keys "sso-client-secret" }}{{ end -}}
{{- range $keys }}{{ if not (hasKey ($s.data | default dict) .) }}{{ fail (printf "Secret %s has no key %s" $s.metadata.name .) }}{{ end }}{{ end -}}
{{- end -}}
{{- end -}}
{{- end -}}
