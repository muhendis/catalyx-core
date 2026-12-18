{{/* Resource names are fixed (catalyx-*): one Catalyx per namespace. */}}

{{- define "catalyx.labels" -}}
app.kubernetes.io/part-of: catalyx
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- with .Values.commonLabels }}
{{ toYaml . }}
{{- end }}
{{- end -}}

{{/* Pod selector. Usage: include "catalyx.select" "api" */}}
{{- define "catalyx.select" -}}
app.kubernetes.io/name: catalyx-{{ . }}
{{- end -}}

{{/* Where a Prometheus finds a pod's metrics (the common prometheus.io annotations; D59). Usage:
include "catalyx.scrape" (dict "on" true "port" 8081 "path" "/metrics") | fromYaml */}}
{{- define "catalyx.scrape" -}}
{{- if .on -}}
prometheus.io/scrape: "true"
prometheus.io/port: {{ .port | quote }}
prometheus.io/path: {{ .path | quote }}
{{- end -}}
{{- end -}}

{{/* Pod template metadata. Usage: include "catalyx.podMeta" (dict "root" $ "name" "api" "annotations" (dict ...)) */}}
{{- define "catalyx.podMeta" -}}
labels:
  {{- include "catalyx.select" .name | nindent 2 }}
  app.kubernetes.io/part-of: catalyx
  {{- with .root.Values.commonLabels }}
  {{- toYaml . | nindent 2 }}
  {{- end }}
{{- with merge (deepCopy (.annotations | default dict)) .root.Values.podAnnotations }}
annotations: {{- toYaml . | nindent 2 }}
{{- end }}
{{- end -}}

{{- define "catalyx.environment" -}}
{{- .Values.environment | default .Values.hosts.app -}}
{{- end -}}

{{- define "catalyx.issuer" -}}
https://{{ .Values.hosts.identity }}/realms/catalyx
{{- end -}}

{{/* In-cluster Keycloak base URL (JWKS, the API's admin calls): never the public hostname. */}}
{{- define "catalyx.keycloakUrl" -}}
http://catalyx-keycloak.{{ .Release.Namespace }}.svc.cluster.local:8080
{{- end -}}

{{/* In-cluster JWKS: never through the public hostname. */}}
{{- define "catalyx.jwksUrl" -}}
http://catalyx-keycloak.{{ .Release.Namespace }}.svc.cluster.local:8080/realms/catalyx/protocol/openid-connect/certs
{{- end -}}

{{/* Pod settings for every pod: no service account token (only the API and the workspaces reconciler
talk to the Kubernetes API, D57: they use catalyx.podSecurityWith), pull secrets and scheduling. */}}
{{- define "catalyx.podCommon" -}}
{{ include "catalyx.podCommonWith" (dict "root" . "token" false) }}
{{- end -}}

{{/* Usage: include "catalyx.podCommonWith" (dict "root" $ "token" true|false) */}}
{{- define "catalyx.podCommonWith" -}}
automountServiceAccountToken: {{ .token }}
{{- with .root.Values.imagePullSecrets }}
imagePullSecrets: {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .root.Values.priorityClassName }}
priorityClassName: {{ . }}
{{- end }}
{{- with .root.Values.nodeSelector }}
nodeSelector: {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .root.Values.tolerations }}
tolerations: {{- toYaml . | nindent 2 }}
{{- end }}
{{- end -}}

{{/* values.affinity plus optional extra rules. Usage: include "catalyx.affinity" (dict "root" $ "extra" (dict ...)) */}}
{{- define "catalyx.affinity" -}}
{{- with merge (deepCopy (.extra | default dict)) (deepCopy .root.Values.affinity) }}
affinity: {{- toYaml . | nindent 2 }}
{{- end }}
{{- end -}}

{{/*
podCommon plus a non-root securityContext without a fixed UID by default, so
OpenShift restricted-v2 and plain Kubernetes accept the same spec; podSecurityContext
adds e.g. fsGroup where the storage needs it.
*/}}
{{- define "catalyx.podSecurity" -}}
{{ include "catalyx.podSecurityWith" (dict "root" . "token" false) }}
{{- end -}}

{{/* Usage: include "catalyx.podSecurityWith" (dict "root" $ "token" true|false) */}}
{{- define "catalyx.podSecurityWith" -}}
{{ include "catalyx.podCommonWith" . }}
{{- $base := dict "runAsNonRoot" true "seccompProfile" (dict "type" "RuntimeDefault") }}
securityContext: {{- merge (deepCopy .root.Values.podSecurityContext) $base | toYaml | nindent 2 }}
{{- end -}}

{{- define "catalyx.containerSecurity" -}}
imagePullPolicy: {{ .Values.imagePullPolicy }}
securityContext:
  allowPrivilegeEscalation: false
  capabilities: { drop: [ALL] }
  seccompProfile: { type: RuntimeDefault }
{{- end -}}

{{/* Spread replicas over nodes (soft). Usage: include "catalyx.spread" (dict "name" "api" "replicas" n) */}}
{{- define "catalyx.spread" -}}
{{- if gt (int .replicas) 1 }}
topologySpreadConstraints:
  - maxSkew: 1
    topologyKey: kubernetes.io/hostname
    whenUnsatisfiable: ScheduleAnyway
    labelSelector:
      matchLabels: {{- include "catalyx.select" .name | nindent 8 }}
{{- end }}
{{- end -}}

{{/* Checks the schema cannot express. */}}
{{- define "catalyx.validate" -}}
{{- if not (and .Values.hosts.app .Values.hosts.identity) -}}
{{- fail "set the cluster's hostnames: --set hosts.app=catalyx.<domain> --set hosts.identity=id.<domain>" -}}
{{- end -}}
{{- if and (or .Values.api.enabled .Values.web.enabled) (not .Values.imageRegistry) -}}
{{- fail "set the cluster's image registry for api and web: --set imageRegistry=<registry> (docs/install.md)" -}}
{{- end -}}
{{- if and .Values.gateway.enabled (not .Values.api.enabled) -}}
{{- fail "gateway.enabled needs api.enabled: the gateway gets its routes from the API" -}}
{{- end -}}
{{- if and (not .Values.postgres.enabled) (not .Values.externalDatabase.host) -}}
{{- fail "postgres.enabled is false: set externalDatabase.host" -}}
{{- end -}}
{{- if and .Values.workspaces.enabled (not .Values.api.enabled) -}}
{{- fail "workspaces.enabled needs api.enabled: people make notebooks through the API" -}}
{{- end -}}
{{- if and .Values.workspaces.enabled (not .Values.hosts.kubeflow) -}}
{{- fail "workspaces.enabled needs hosts.kubeflow: Kubeflow runs the notebooks (docs/workspaces.md)" -}}
{{- end -}}
{{- if and .Values.workspaces.enabled (not .Values.hosts.notebooks) -}}
{{- fail "workspaces.enabled needs hosts.notebooks: notebooks open at https://<hosts.notebooks>/notebook/... (D73, docs/workspaces.md)" -}}
{{- end -}}
{{- if and .Values.hosting.enabled (not .Values.workspaces.enabled) -}}
{{- fail "hosting.enabled needs workspaces.enabled: apps belong to team workspaces (docs/hosting.md)" -}}
{{- end -}}
{{- if and .Values.hosting.enabled (not .Values.gateway.enabled) -}}
{{- fail "hosting.enabled needs gateway.enabled: apps are reached only through the gateway (D76)" -}}
{{- end -}}
{{- if and .Values.hosting.enabled (not .Values.hosting.registries) -}}
{{- fail "hosting.enabled needs at least one image registry in hosting.registries" -}}
{{- end -}}
{{- if and .Values.hosts.notebooks (not .Values.hosts.kubeflow) -}}
{{- fail "hosts.notebooks needs hosts.kubeflow: Kubeflow's oauth2-proxy serves both, with the Keycloak client kubeflow" -}}
{{- end -}}
{{- with .Values.passwords.existingSecret -}}
{{- $s := lookup "v1" "Secret" $.Release.Namespace . -}}
{{- if $s -}}
{{- $keys := list "database-password" "keycloak-admin-password" "keycloak-bootstrap-password" "api-client-secret" -}}
{{- if $.Values.testUsers }}{{ $keys = append $keys "test-password" }}{{ end -}}
{{- if $.Values.hosts.kubeflow }}{{ $keys = append $keys "kubeflow-client-secret" }}{{ end -}}
{{- if $.Values.hosts.litellm }}{{ $keys = append $keys "litellm-client-secret" }}{{ end -}}
{{- if $.Values.hosts.grafana }}{{ $keys = append $keys "grafana-client-secret" }}{{ end -}}
{{- if $.Values.workspaces.enabled }}{{ $keys = append $keys "catalyx-database-password" }}{{ end -}}
{{- range $keys }}{{ if not (hasKey ($s.data | default dict) .) }}{{ fail (printf "Secret %s has no key %s" $s.metadata.name .) }}{{ end }}{{ end -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/* api/web image: <imageRegistry>/<name:tag>. Call with (dict "root" $ "image" .Values.api.image). */}}
{{- define "catalyx.appImage" -}}
{{- printf "%s/%s" (trimSuffix "/" .root.Values.imageRegistry) .image -}}
{{- end -}}

{{/* Secret with the passwords: yours (passwords.existingSecret) or the chart's. */}}
{{- define "catalyx.secretName" -}}
{{- .Values.passwords.existingSecret | default "catalyx-secrets" -}}
{{- end -}}

{{/* Database connection: the in-chart Postgres or externalDatabase. */}}
{{- define "catalyx.db" -}}
{{- if .Values.postgres.enabled -}}
{{- dict "host" "catalyx-postgres" "port" 5432 "database" "keycloak" "user" "keycloak" "sslMode" "disable" | toJson -}}
{{- else -}}
{{- .Values.externalDatabase | toJson -}}
{{- end -}}
{{- end -}}

{{/* Environment the API and the workspaces reconciler share (D57), besides catalyx-api-config. */}}
{{- define "catalyx.workspacesEnv" -}}
- name: CATALYX_DB_PASSWORD
  valueFrom: { secretKeyRef: { name: {{ include "catalyx.secretName" . }}, key: catalyx-database-password } }
- name: POD_NAMESPACE
  valueFrom: { fieldRef: { fieldPath: metadata.namespace } }
- name: POD_NAME
  valueFrom: { fieldRef: { fieldPath: metadata.name } }
{{- end -}}
