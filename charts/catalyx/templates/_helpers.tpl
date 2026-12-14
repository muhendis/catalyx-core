{{/* Resource name for a component: <release>-<component>, e.g. catalyx-api. */}}
{{- define "catalyx.name" -}}
{{- printf "%s-%s" .root.Release.Name .component | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "catalyx.labels" -}}
app.kubernetes.io/name: {{ .component }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
app.kubernetes.io/part-of: catalyx
app.kubernetes.io/managed-by: {{ .root.Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .root.Chart.Name .root.Chart.Version }}
{{- end -}}

{{- define "catalyx.selectorLabels" -}}
app.kubernetes.io/name: {{ .component }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
{{- end -}}

{{/* repository@digest when a digest is set, else repository:tag. */}}
{{- define "catalyx.image" -}}
{{- if .digest -}}
{{ .repository }}@{{ .digest }}
{{- else -}}
{{ .repository }}:{{ .tag }}
{{- end -}}
{{- end -}}

{{/*
Pod security context. Works under OpenShift restricted-v2 as is; K3s adds
runAsUser/fsGroup through values where the image needs them.
*/}}
{{- define "catalyx.podSecurityContext" -}}
runAsNonRoot: true
seccompProfile:
  type: RuntimeDefault
{{- with . }}
{{ toYaml . }}
{{- end }}
{{- end -}}

{{- define "catalyx.containerSecurityContext" -}}
allowPrivilegeEscalation: false
capabilities:
  drop: ["ALL"]
{{- end -}}

{{- define "catalyx.imagePullSecrets" -}}
{{- with .Values.imagePullSecrets }}
imagePullSecrets:
{{ toYaml . }}
{{- end }}
{{- end -}}

{{- define "catalyx.issuer" -}}
https://{{ .Values.hosts.identity }}/realms/{{ .Values.keycloak.realm }}
{{- end -}}

{{/* In-cluster JWKS URL: avoids hairpinning through the public hostname. */}}
{{- define "catalyx.jwksUrl" -}}
http://{{ include "catalyx.name" (dict "root" . "component" "keycloak") }}.{{ .Release.Namespace }}.svc.cluster.local:8080/realms/{{ .Values.keycloak.realm }}/protocol/openid-connect/certs
{{- end -}}
