{{/* Resource names are fixed (catalyx-litellm*): one LiteLLM per namespace. */}}

{{- define "litellm.labels" -}}
app.kubernetes.io/part-of: catalyx
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- with .Values.commonLabels }}
{{ toYaml . }}
{{- end }}
{{- end -}}

{{/* Pod selector. Usage: include "litellm.select" "postgres" */}}
{{- define "litellm.select" -}}
app.kubernetes.io/name: {{ . }}
{{- end -}}

{{- define "litellm.secretName" -}}
{{- .Values.passwords.existingSecret | default "catalyx-litellm-secrets" -}}
{{- end -}}

{{/* No service account token (no pod talks to the Kubernetes API), pull secrets, scheduling. */}}
{{- define "litellm.podCommon" -}}
automountServiceAccountToken: false
{{- with .Values.imagePullSecrets }}
imagePullSecrets: {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.nodeSelector }}
nodeSelector: {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .Values.tolerations }}
tolerations: {{- toYaml . | nindent 2 }}
{{- end }}
{{- end -}}

{{- define "litellm.validate" -}}
{{- if not .Values.hosts.litellm -}}
{{- fail "set the cluster's hostname: --set hosts.litellm=litellm-ai-platform-poc.<apps-domain>" -}}
{{- end -}}
{{- with .Values.passwords.existingSecret -}}
{{- $s := lookup "v1" "Secret" $.Release.Namespace . -}}
{{- if $s -}}
{{- range list "master-key" "ui-password" "database-password" }}{{ if not (hasKey ($s.data | default dict) .) }}{{ fail (printf "Secret %s has no key %s" $s.metadata.name .) }}{{ end }}{{ end -}}
{{- end -}}
{{- end -}}
{{- end -}}
