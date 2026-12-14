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
https://{{ required "hosts.identity is required" .Values.hosts.identity }}/realms/catalyx
{{- end -}}

{{/* In-cluster JWKS: never through the public hostname. */}}
{{- define "catalyx.jwksUrl" -}}
http://catalyx-keycloak.{{ .Release.Namespace }}.svc.cluster.local:8080/realms/catalyx/protocol/openid-connect/certs
{{- end -}}

{{/* Non-root without a fixed UID: accepted by OpenShift restricted-v2 and plain Kubernetes. */}}
{{- define "catalyx.podSecurity" -}}
securityContext:
  runAsNonRoot: true
  seccompProfile: { type: RuntimeDefault }
{{- with .Values.imagePullSecrets }}
imagePullSecrets: {{- toYaml . | nindent 2 }}
{{- end }}
{{- end -}}

{{- define "catalyx.containerSecurity" -}}
securityContext:
  allowPrivilegeEscalation: false
  capabilities: { drop: [ALL] }
{{- end -}}
