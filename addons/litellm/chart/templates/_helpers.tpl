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

{{/* Catalyx's namespace: this chart's namespace without -litellm (D69). */}}
{{- define "litellm.platform" -}}
{{- if not (hasSuffix "-litellm" .Release.Namespace) -}}
{{- fail (printf "install LiteLLM in <Catalyx namespace>-litellm (e.g. -n ai-platform-poc-litellm), not %s" .Release.Namespace) -}}
{{- end -}}
{{- trimSuffix "-litellm" .Release.Namespace -}}
{{- end -}}

{{- define "litellm.keycloakUrl" -}}
http://catalyx-keycloak.{{ include "litellm.platform" . }}.svc.cluster.local:8080
{{- end -}}

{{- define "litellm.validate" -}}
{{- $_ := include "litellm.platform" . -}}
{{- if not .Values.hosts.litellm -}}
{{- fail "set the cluster's hostname: --set hosts.litellm=litellm-ai-platform-poc.<apps-domain>" -}}
{{- end -}}
{{- with .Values.passwords.existingSecret -}}
{{- $s := lookup "v1" "Secret" $.Release.Namespace . -}}
{{- if $s -}}
{{- $keys := list "master-key" "ui-password" "database-password" -}}
{{- if $.Values.hosts.identity }}{{ $keys = append $keys "sso-client-secret" }}{{ end -}}
{{- range $keys }}{{ if not (hasKey ($s.data | default dict) .) }}{{ fail (printf "Secret %s has no key %s" $s.metadata.name .) }}{{ end }}{{ end -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/* LiteLLM's config.yaml: litellm.config, plus, with Keycloak sign-in, the UI restricted to the admin
group (checked before LiteLLM creates the user, so refused users take no seat). */}}
{{- define "litellm.config" -}}
{{- $c := deepCopy .Values.litellm.config -}}
{{- if .Values.hosts.identity -}}
{{- $gs := get $c "general_settings" | default dict -}}
{{- $_ := set $gs "ui_access_mode" (dict "type" "restricted_sso_group" "restricted_sso_group" .Values.keycloak.adminGroup "sso_group_jwt_field" "groups") -}}
{{- $_ := set $c "general_settings" $gs -}}
{{- end -}}
{{- toYaml $c -}}
{{- end -}}
