# Filestash 服务账号认证跳转

适用于使用 Filestash 表单登录访问对象存储的网关。先核实部署实际支持的认证流程和一份同账号、同入口的成功基线。历史上传及哈希读回记录能证明当时可用，当前账号权限仍需重新验证。

## 定位首个断点

1. 从网关实际运行的网络发起不跟随跳转的只读探测。确认公开配置仍有目标连接标签，然后单独记录 `GET /api/session/auth/?action=redirect&label=<已配置标签>` 的状态码和跳转目标。调用应用实际使用的适配器打印请求方法、路径和状态，保留密码、令牌及 Cookie 值在日志之外。
2. 对表单认证，首次 GET 应返回可提交到同源认证入口的表单。若这一步已经返回跨入口的 `303`，且网关尚未发出凭据 POST，断点在提交凭据之前。Filestash 上游在调用认证插件入口前会设置 `ssoref` 来记录登录状态。若拿到该 Cookie 后访问 `/api/session` 仍为 `401`，当前会话尚未认证。提交表单之后的 `303` 可能属于正常登录流程，须再核对会话。[Filestash 认证中间件源码](https://github.com/mickael-kerjean/filestash/blob/master/server/pkg/session/handler_auth_idp.go#L101)
3. 记录管理接口的授权结果及尚未覆盖的阶段。表单 GET 跳转无法判断密码有效性、对象存储权限或 S3 API 凭据。若管理接口返回 `403`，将公网请求时间、路径和状态交给有权限的运维对照日志。

## 区分上游认证与反向代理

- 从目标服务器对比 Filestash upstream 和公网的同一次认证入口请求，核对实例、请求路径、查询参数和实际转发的 Host、协议等条件。对 Nginx 比对 `$upstream_status`、`$upstream_http_location` 与 `$sent_http_location`。upstream 返回表单而公网返回重定向，或两端的跳转地址不同，就检查命中的 `location` 与 `return`、`rewrite`、`proxy_redirect`。若 upstream 自身返回相同跳转，优先检查 Filestash 的认证插件。
- 在 Filestash 管理页的 Storage → Authentication Middleware 对比可用基线和当前生效的 `middleware.identity_provider.type`、`middleware.identity_provider.params`、`middleware.attribute_mapping.related_backend` 及 `middleware.attribute_mapping.params`。先确认配置由持久化文件、`CONFIG_JSON` 或其他配置源加载。上游实现先选择认证插件，再处理连接标签。新增标签能否获得独立认证需要在当前部署验证。[Filestash 配置说明](https://www.filestash.app/docs/guide/configuration.html)
- 对确认的配置回归，备份生效配置后恢复对应的认证设置、存储映射或代理规则。员工单点登录属于有意变更时，保留该入口，由运维为网关提供部署支持的机器认证入口，并将服务身份映射到获准的存储前缀。

## 恢复验证与预防

从网关所在网络复用既有服务凭据，先确认会话返回 `200` 且 `is_authenticated=true`，再在授权测试前缀创建目录、上传验收对象并独立下载核对哈希。认证通过只完成这一阶段。若应用还承诺保存新版文档，再实测实际编辑流程，从对象存储读回新版本并确认内容后更新交接状态。

修改认证插件、代理规则或应用入口前后，从网关网络复跑同一登录与读写探针。记录脱敏后的请求方法、状态、认证阶段和读回证据，以便下次确定变更发生在哪一层。
