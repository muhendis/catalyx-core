{{/* Resource names are fixed (catalyx-*): one Catalyx per namespace. */}}

{{- define "catalyx.labels" -}}
app.kubernetes.io/part-of: catalyx
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end -}}

{{/* Pod selector. Usage: include "catalyx.select" "api" */}}
{{- define "catalyx.select" -}}
app.kubernetes.io/name: catalyx-{{ . }}
{{- end -}}

{{- define "catalyx.issuer" -}}
https://{{ .Values.hosts.identity }}/realms/catalyx
{{- end -}}

{{/* In-cluster JWKS: never through the public hostname. */}}
{{- define "catalyx.jwksUrl" -}}
http://catalyx-keycloak.{{ .Release.Namespace }}.svc.cluster.local:8080/realms/catalyx/protocol/openid-connect/certs
{{- end -}}

{{/*
Pod-level settings shared by every pod. Non-root without a fixed UID by default, so
OpenShift restricted-v2 and plain Kubernetes accept the same spec; podSecurityContext
adds e.g. fsGroup where the storage needs it. No pod talks to the
Kubernetes API, so no service account token is mounted.
*/}}
{{- define "catalyx.podSecurity" -}}
automountServiceAccountToken: false
{{- $base := dict "runAsNonRoot" true "seccompProfile" (dict "type" "RuntimeDefault") }}
securityContext: {{- merge (deepCopy .Values.podSecurityContext) $base | toYaml | nindent 2 }}
{{- with .Values.imagePullSecrets }}
imagePullSecrets: {{- toYaml . | nindent 2 }}
{{- end }}
{{- end -}}

{{- define "catalyx.containerSecurity" -}}
securityContext:
  allowPrivilegeEscalation: false
  capabilities: { drop: [ALL] }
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
