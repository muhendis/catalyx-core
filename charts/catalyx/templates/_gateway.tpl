{{/*
API gateway (Envoy): the published services and Envoy's configuration.
With testUsers, two services for the acceptance tests are added; they forward to catalyx-api
and need the role of the test-only Keycloak client catalyx-acceptance-service.
*/}}

{{/* {"services": [...]}: values gateway.services with defaults, plus the test services. */}}
{{- define "catalyx.gatewayServices" -}}
{{- $out := list -}}
{{- $all := .Values.gateway.services -}}
{{- if .Values.testUsers -}}
{{- $api := printf "http://catalyx-api.%s.svc.cluster.local:8080/api/" .Release.Namespace -}}
{{- $all = concat $all (list
  (dict "name" "catalyx-test" "url" $api "audience" "catalyx-acceptance-service")
  (dict "name" "catalyx-test-limit" "url" $api "audience" "catalyx-acceptance-service" "requestsPerMinute" 3)) -}}
{{- end -}}
{{- $seen := dict -}}
{{- range $all -}}
{{- if hasKey $seen .name }}{{ fail (printf "gateway.services: %s is listed twice" .name) }}{{ end -}}
{{- $_ := set $seen .name true -}}
{{- $u := urlParse .url -}}
{{- $hostPort := splitList ":" $u.host -}}
{{- $base := $u.path | default "/" -}}
{{- if not (hasSuffix "/" $base) }}{{ $base = printf "%s/" $base }}{{ end -}}
{{- $out = append $out (dict
  "name" .name
  "host" (first $hostPort)
  "port" (ternary (last $hostPort) "80" (eq (len $hostPort) 2) | int)
  "base" $base
  "audience" (.audience | default .name)
  "requestsPerMinute" (.requestsPerMinute | default 0 | int)
  "timeoutSeconds" (.timeoutSeconds | default 30 | int)) -}}
{{- end -}}
{{- dict "services" $out | toJson -}}
{{- end -}}

{{/* Envoy bootstrap (v3 API). Admin only on 127.0.0.1; health and metrics on 8081. */}}
{{- define "catalyx.gatewayConfig" -}}
{{- $services := (include "catalyx.gatewayServices" . | fromJson).services -}}
{{- $keycloak := printf "catalyx-keycloak.%s.svc.cluster.local" .Release.Namespace -}}
admin:
  address: { socket_address: { address: 127.0.0.1, port_value: 9901 } }
overload_manager:
  resource_monitors:
    - name: envoy.resource_monitors.global_downstream_max_connections
      typed_config:
        "@type": type.googleapis.com/envoy.extensions.resource_monitors.downstream_connections.v3.DownstreamConnectionsConfig
        max_active_downstream_connections: 10000
static_resources:
  listeners:
    - name: gateway
      address: { socket_address: { address: 0.0.0.0, port_value: 8080 } }
      filter_chains:
        - filters:
            - name: envoy.filters.network.http_connection_manager
              typed_config:
                "@type": type.googleapis.com/envoy.extensions.filters.network.http_connection_manager.v3.HttpConnectionManager
                stat_prefix: gateway
                normalize_path: true
                merge_slashes: true
                path_with_escaped_slashes_action: UNESCAPE_AND_REDIRECT
                access_log:
                  - name: envoy.access_loggers.stdout
                    typed_config:
                      "@type": type.googleapis.com/envoy.extensions.access_loggers.stream.v3.StdoutAccessLog
                      log_format:
                        json_format:
                          time: "%START_TIME%"
                          method: "%REQ(:METHOD)%"
                          path: "%REQ(X-ENVOY-ORIGINAL-PATH?:PATH)%"
                          status: "%RESPONSE_CODE%"
                          flags: "%RESPONSE_FLAGS%"
                          detail: "%RESPONSE_CODE_DETAILS%"
                          service: "%UPSTREAM_CLUSTER%"
                          client: "%DYNAMIC_METADATA(envoy.filters.http.jwt_authn:payload:azp)%"
                          subject: "%DYNAMIC_METADATA(envoy.filters.http.jwt_authn:payload:sub)%"
                          duration_ms: "%DURATION%"
                          request_id: "%REQ(X-REQUEST-ID)%"
                # Envoy's own errors (401, 403, 404, 429, 503) are JSON marked with their source,
                # like the API's ("source":"catalyx-api"); a service's answers pass unchanged.
                local_reply_config:
                  mappers:
                    - filter:
                        status_code_filter:
                          comparison: { op: GE, value: { default_value: 400, runtime_key: local_reply_error_from } }
                      body_format_override:
                        content_type: application/json
                        json_format:
                          error: "%LOCAL_REPLY_BODY%"
                          status: "%RESPONSE_CODE%"
                          source: catalyx-gateway
                route_config:
                  name: gateway
                  virtual_hosts:
                    - name: gateway
                      domains: ["*"]
                      routes:
                        {{- range $services }}
                        - match: { path_separated_prefix: /gateway/{{ .name }} }
                          route:
                            cluster: service-{{ .name }}
                            timeout: {{ int .timeoutSeconds }}s
                            regex_rewrite:
                              pattern: { regex: "^/gateway/{{ .name }}/?" }
                              substitution: {{ .base | quote }}
                          typed_per_filter_config:
                            envoy.filters.http.jwt_authn:
                              "@type": type.googleapis.com/envoy.extensions.filters.http.jwt_authn.v3.PerRouteConfig
                              requirement_name: {{ .name }}
                            {{- if gt (int .requestsPerMinute) 0 }}
                            envoy.filters.http.local_ratelimit:
                              "@type": type.googleapis.com/envoy.extensions.filters.http.local_ratelimit.v3.LocalRateLimit
                              stat_prefix: {{ .name }}
                              token_bucket: { max_tokens: {{ int .requestsPerMinute }}, tokens_per_fill: {{ int .requestsPerMinute }}, fill_interval: 60s }
                              filter_enabled: { runtime_key: ratelimit_enabled, default_value: { numerator: 100, denominator: HUNDRED } }
                              filter_enforced: { runtime_key: ratelimit_enforced, default_value: { numerator: 100, denominator: HUNDRED } }
                            {{- end }}
                        {{- end }}
                        # Up check for browsers and monitors: no token, no service behind it.
                        - match: { path: /gateway/ }
                          direct_response: { status: 200, body: { inline_string: '{"status":"ok","source":"catalyx-gateway"}' } }
                          response_headers_to_add:
                            - { header: { key: content-type, value: application/json }, append_action: OVERWRITE_IF_EXISTS_OR_ADD }
                        - match: { prefix: / }
                          direct_response: { status: 404, body: { inline_string: "no such service" } }
                http_filters:
                  - name: envoy.filters.http.jwt_authn
                    typed_config:
                      "@type": type.googleapis.com/envoy.extensions.filters.http.jwt_authn.v3.JwtAuthentication
                      providers:
                        keycloak:
                          issuer: {{ include "catalyx.issuer" . | quote }}
                          remote_jwks:
                            http_uri: { uri: {{ include "catalyx.jwksUrl" . | quote }}, cluster: keycloak, timeout: 5s }
                            cache_duration: 300s
                            async_fetch: { failed_refetch_duration: 5s }
                          forward: true             # the service gets the token and can check it too
                          clock_skew_seconds: 5     # the API allows the same
                          payload_in_metadata: payload
                      requirement_map:
                        {{- range $services }}
                        {{ .name }}:
                          provider_and_audiences: { provider_name: keycloak, audiences: [{{ .audience | quote }}] }
                        {{- else }} {}
                        {{- end }}
                  - name: envoy.filters.http.local_ratelimit
                    typed_config:
                      "@type": type.googleapis.com/envoy.extensions.filters.http.local_ratelimit.v3.LocalRateLimit
                      stat_prefix: gateway
                  - name: envoy.filters.http.router
                    typed_config:
                      "@type": type.googleapis.com/envoy.extensions.filters.http.router.v3.Router
    - name: health
      address: { socket_address: { address: 0.0.0.0, port_value: 8081 } }
      filter_chains:
        - filters:
            - name: envoy.filters.network.http_connection_manager
              typed_config:
                "@type": type.googleapis.com/envoy.extensions.filters.network.http_connection_manager.v3.HttpConnectionManager
                stat_prefix: health
                route_config:
                  virtual_hosts:
                    - name: health
                      domains: ["*"]
                      routes:
                        - { match: { path: /ready }, route: { cluster: admin } }
                        - { match: { path: /stats/prometheus }, route: { cluster: admin } }
                http_filters:
                  - name: envoy.filters.http.router
                    typed_config:
                      "@type": type.googleapis.com/envoy.extensions.filters.http.router.v3.Router
  clusters:
    - name: admin
      type: STATIC
      load_assignment:
        cluster_name: admin
        endpoints: [{ lb_endpoints: [{ endpoint: { address: { socket_address: { address: 127.0.0.1, port_value: 9901 } } } }] }]
    - name: keycloak
      type: STRICT_DNS
      connect_timeout: 5s
      load_assignment:
        cluster_name: keycloak
        endpoints: [{ lb_endpoints: [{ endpoint: { address: { socket_address: { address: {{ $keycloak }}, port_value: 8080 } } } }] }]
    {{- range $services }}
    - name: service-{{ .name }}
      type: STRICT_DNS
      connect_timeout: 5s
      load_assignment:
        cluster_name: service-{{ .name }}
        endpoints: [{ lb_endpoints: [{ endpoint: { address: { socket_address: { address: {{ .host }}, port_value: {{ int .port }} } } } }] }]
    {{- end }}
{{- end -}}
