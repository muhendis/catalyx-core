{{/*
API gateway (Envoy). Envoy's listener, token check and filters are static (below); its routes and
service clusters come from the API (REST xDS on catalyx-api:8082), which merges the services from
values with those published in the app (D42).
*/}}

{{/*
{"services": [...]}: values gateway.services with defaults, the sample service hello (D44) when
gateway.hello is on, plus, with testUsers, two services for
the acceptance tests that forward to catalyx-api and need the role of the test-only Keycloak client
catalyx-acceptance-service. The API reads them as CATALYX_GATEWAY_STATIC.
*/}}
{{- define "catalyx.gatewayServices" -}}
{{- $out := list -}}
{{- $all := .Values.gateway.services -}}
{{- if .Values.gateway.hello.enabled -}}
{{- $all = append $all (dict "name" "hello" "url" (printf "http://catalyx-hello.%s.svc.cluster.local:8080/" .Release.Namespace) "audience" "svc-hello" "requestsPerMinute" 600) -}}
{{- end -}}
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
{{- $out = append $out (dict
  "name" .name
  "url" .url
  "audience" (.audience | default .name)
  "requestsPerMinute" (.requestsPerMinute | default 0 | int)
  "timeoutSeconds" (.timeoutSeconds | default 30 | int)) -}}
{{- end -}}
{{- dict "services" $out | toJson -}}
{{- end -}}

{{/* Envoy bootstrap (v3 API). Admin only on 127.0.0.1; health and metrics on 8081. */}}
{{- define "catalyx.gatewayConfig" -}}
{{- $_ := include "catalyx.gatewayServices" . -}}{{/* fails early on a duplicate name */}}
{{- $keycloak := printf "catalyx-keycloak.%s.svc.cluster.local" .Release.Namespace -}}
{{- $xds := "{ api_type: REST, transport_api_version: V3, cluster_names: [catalyx-api-xds], refresh_delay: 3s, request_timeout: 2s }" -}}
node: { id: catalyx-gateway, cluster: catalyx-gateway }
admin:
  address: { socket_address: { address: 127.0.0.1, port_value: 9901 } }
overload_manager:
  resource_monitors:
    - name: envoy.resource_monitors.global_downstream_max_connections
      typed_config:
        "@type": type.googleapis.com/envoy.extensions.resource_monitors.downstream_connections.v3.DownstreamConnectionsConfig
        max_active_downstream_connections: 10000
# Service clusters and routes: polled from the API every 3 s. Envoy keeps the last good
# configuration while the API is unreachable.
dynamic_resources:
  cds_config:
    resource_api_version: V3
    initial_fetch_timeout: 10s
    api_config_source: {{ $xds }}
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
                          token: "%DYNAMIC_METADATA(envoy.filters.http.jwt_authn:payload:jti)%"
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
                rds:
                  route_config_name: gateway
                  config_source:
                    resource_api_version: V3
                    initial_fetch_timeout: 10s
                    api_config_source: {{ $xds }}
                http_filters:
                  # Access tokens (cxt_..., D44): the API swaps one for a short Keycloak JWT of
                  # its credential, or refuses it; other requests pass unchanged. If the API cannot
                  # answer, requests go on unchanged and an access token then fails the JWT check
                  # below (401), so this filter never opens anything.
                  - name: envoy.filters.http.ext_authz
                    typed_config:
                      "@type": type.googleapis.com/envoy.extensions.filters.http.ext_authz.v3.ExtAuthz
                      transport_api_version: V3
                      failure_mode_allow: true
                      http_service:
                        server_uri: { uri: {{ printf "http://catalyx-api.%s.svc.cluster.local:8082" .Release.Namespace | quote }}, cluster: catalyx-api-xds, timeout: 2s }
                        path_prefix: /v3/authz
                        authorization_request:
                          allowed_headers: { patterns: [{ exact: authorization }] }
                        authorization_response:
                          allowed_upstream_headers: { patterns: [{ exact: authorization }] }
                  # Each service's route asks for requirement "token" and an RBAC rule on the
                  # token's audience; routes without them (up check, 404) need no token.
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
                        token: { provider_name: keycloak }
                  - name: envoy.filters.http.rbac
                    typed_config:
                      "@type": type.googleapis.com/envoy.extensions.filters.http.rbac.v3.RBAC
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
    - name: catalyx-api-xds
      type: STRICT_DNS
      connect_timeout: 2s
      load_assignment:
        cluster_name: catalyx-api-xds
        endpoints: [{ lb_endpoints: [{ endpoint: { address: { socket_address: { address: catalyx-api.{{ .Release.Namespace }}.svc.cluster.local, port_value: 8082 } } } }] }]
{{- end -}}
