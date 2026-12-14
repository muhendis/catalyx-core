{{/*
Resource names are fixed (catalyx-*): one Catalyx per namespace. Fixed names
keep scripts and tests simple.
*/}}

{{- define "catalyx.labels" -}}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
app.kubernetes.io/part-of: catalyx
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{/* Usage: include "catalyx.selectorLabels" (list . "api") */}}
{{- define "catalyx.selectorLabels" -}}
app.kubernetes.io/name: catalyx-{{ index . 1 }}
app.kubernetes.io/instance: {{ (index . 0).Release.Name }}
{{- end -}}

{{- define "catalyx.componentLabels" -}}
{{ include "catalyx.labels" (index . 0) }}
{{ include "catalyx.selectorLabels" . }}
{{- end -}}

{{- define "catalyx.appHost" -}}
{{- required "set global.hosts.app (e.g. catalyx.example.com)" .Values.global.hosts.app -}}
{{- end -}}

{{- define "catalyx.identityHost" -}}
{{- required "set global.hosts.identity (e.g. id.example.com)" .Values.global.hosts.identity -}}
{{- end -}}

{{- define "catalyx.issuer" -}}
https://{{ include "catalyx.identityHost" . }}/realms/catalyx
{{- end -}}

{{/* In-cluster JWKS: never hairpin through the public hostname. */}}
{{- define "catalyx.jwksUrl" -}}
http://catalyx-keycloak.{{ .Release.Namespace }}.svc.cluster.local:8080/realms/catalyx/protocol/openid-connect/certs
{{- end -}}

{{/* "true" when kgateway checks JWTs on /api */}}
{{- define "catalyx.edgeJwt" -}}
{{- if and .Values.httpRoute.enabled .Values.httpRoute.kgatewayJwt .Values.api.enabled -}}true{{- end -}}
{{- end -}}

{{/* repository@digest if digest is set, else repository:tag */}}
{{- define "catalyx.image" -}}
{{- if .digest -}}{{ .repository }}@{{ .digest }}{{- else -}}{{ .repository }}:{{ .tag }}{{- end -}}
{{- end -}}

{{/* Non-root, no fixed UID: valid under OpenShift restricted-v2 and Pod Security "restricted". */}}
{{- define "catalyx.podSecurityContext" -}}
runAsNonRoot: true
seccompProfile:
  type: RuntimeDefault
{{- end -}}

{{- define "catalyx.containerSecurityContext" -}}
allowPrivilegeEscalation: false
capabilities:
  drop: ["ALL"]
{{- end -}}

{{- define "catalyx.imagePullSecrets" -}}
{{- with .Values.imagePullSecrets }}
imagePullSecrets:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- end -}}

{{/* Exposure targets: [name, host, path, service, port] */}}
{{- define "catalyx.backends" -}}
{{- $b := list (list "keycloak" (include "catalyx.identityHost" .) "/" "catalyx-keycloak" 8080) -}}
{{- if .Values.web.enabled }}{{ $b = append $b (list "web" (include "catalyx.appHost" .) "/" "catalyx-web" 8080) }}{{ end -}}
{{- if .Values.api.enabled }}{{ $b = append $b (list "api" (include "catalyx.appHost" .) "/api" "catalyx-api" 8080) }}{{ end -}}
{{- toJson $b -}}
{{- end -}}
