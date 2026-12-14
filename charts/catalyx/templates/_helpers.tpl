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

{{- define "catalyx.issuer" -}}
https://{{ .Values.hosts.identity }}/realms/catalyx
{{- end -}}

{{/* In-cluster JWKS: never through the public hostname. */}}
{{- define "catalyx.jwksUrl" -}}
http://catalyx-keycloak.{{ .Release.Namespace }}.svc.cluster.local:8080/realms/catalyx/protocol/openid-connect/certs
{{- end -}}

{{/* Pod settings for every pod: no service account token (no pod talks to the
Kubernetes API), pull secrets and scheduling. */}}
{{- define "catalyx.podCommon" -}}
automountServiceAccountToken: false
{{- with .Values.imagePullSecrets }}
imagePullSecrets: {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.priorityClassName }}
priorityClassName: {{ . }}
{{- end }}
{{- with .Values.nodeSelector }}
nodeSelector: {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.tolerations }}
tolerations: {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.affinity }}
affinity: {{- toYaml . | nindent 2 }}
{{- end }}
{{- end -}}

{{/*
podCommon plus a non-root securityContext without a fixed UID by default, so
OpenShift restricted-v2 and plain Kubernetes accept the same spec; podSecurityContext
adds e.g. fsGroup where the storage needs it.
*/}}
{{- define "catalyx.podSecurity" -}}
{{ include "catalyx.podCommon" . }}
{{- $base := dict "runAsNonRoot" true "seccompProfile" (dict "type" "RuntimeDefault") }}
securityContext: {{- merge (deepCopy .Values.podSecurityContext) $base | toYaml | nindent 2 }}
{{- end -}}

{{- define "catalyx.containerSecurity" -}}
imagePullPolicy: {{ .Values.imagePullPolicy }}
securityContext:
  allowPrivilegeEscalation: false
  capabilities: { drop: [ALL] }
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
{{- if eq .Values.httpRoute.enabled .Values.route.enabled -}}
{{- fail "enable exactly one of httpRoute.enabled (Gateway API) and route.enabled (OpenShift)" -}}
{{- end -}}
{{- if and .Values.httpRoute.jwt (not .Values.httpRoute.enabled) -}}
{{- fail "httpRoute.jwt needs httpRoute.enabled" -}}
{{- end -}}
{{- end -}}
