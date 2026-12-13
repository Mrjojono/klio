--[[
Klio pour rspamd : analyse les liens des e-mails entrants avec Klio.

  - KLIO_URL_BLOCK : au moins un lien bloqué (liste de menaces, imitation critique…)
  - KLIO_URL_WARN  : au moins un lien suspect (domaine récent, imitation…)
  - KLIO_FAIL      : Klio injoignable ou en erreur (score nul : le courrier passe)
  - KLIO_REWRITTEN : liens remplacés par des liens protégés (option `rewrite`)

Installation : copier ce fichier dans /etc/rspamd/lua.local.d/klio.lua et la section
`klio { ... }` dans /etc/rspamd/rspamd.conf.local (voir klio.conf.example).

Rien n'est publié : Klio reçoit les URL (analyse) et, si `rewrite = true`, le message
(réécriture), jamais stocké. Les URL analysées sont conservées dans Klio comme pour
toute analyse (UrlScan).
]]

local rspamd_http = require "rspamd_http"
local rspamd_logger = require "rspamd_logger"
local lua_util = require "lua_util"
local ucl = require "ucl"

local N = "klio"

local settings = {
  url = "http://127.0.0.1:3000",
  api_key = nil,
  -- Délai HTTP (secondes) et budget d'analyse côté Klio (ms).
  timeout = 6.0,
  scan_budget_ms = 4000,
  max_urls = 30,
  -- Domaines non analysés (vos propres domaines, celui de Klio…).
  skip_domains = {},
  -- Analyser aussi les messages des utilisateurs authentifiés (sortants).
  check_outbound = false,
  -- `policy` (défaut) : redirections suivies pour les raccourcisseurs seulement, pour ne
  -- pas consommer les liens à usage unique (réinitialisation de mot de passe…).
  resolve_redirects = "policy",
  -- Action forcée si un lien est bloqué : nil (score seul), "reject", "add header",
  -- "rewrite subject" ou "soft reject".
  action_on_block = nil,
  block_message = "Message links to a site blocked by Klio",
  -- Réécrire les liens en liens protégés Klio (vérifiés au moment du clic).
  rewrite = false,
  rewrite_max_size = 10 * 1024 * 1024,
  symbol_block = "KLIO_URL_BLOCK",
  symbol_warn = "KLIO_URL_WARN",
  symbol_fail = "KLIO_FAIL",
  symbol_rewritten = "KLIO_REWRITTEN",
  score_block = 12.0,
  score_warn = 4.0,
}

local function headers()
  local h = { ["Content-Type"] = "application/json" }
  if settings.api_key then h["Authorization"] = "Bearer " .. settings.api_key end
  return h
end

local skip = {}

local function skipped(host)
  host = string.lower(host or "")
  while host ~= "" do
    if skip[host] then return true end
    local dot = string.find(host, ".", 1, true)
    if not dot then return false end
    host = string.sub(host, dot + 1)
  end
  return false
end

local function collect_urls(task)
  local out, seen = {}, {}
  for _, u in ipairs(task:get_urls() or {}) do
    local proto = u:get_protocol()
    if (proto == "http" or proto == "https") and not skipped(u:get_host()) then
      local text = u:get_text()
      if text and not seen[text] and #text <= 4096 then
        seen[text] = true
        out[#out + 1] = text
        if #out >= settings.max_urls then break end
      end
    end
  end
  return out
end

local function hosts_of(results, verdict)
  local hosts, seen = {}, {}
  for _, r in ipairs(results) do
    if r.verdict == verdict then
      local host = string.match(r.url, "^%a+://([^/:?#]+)") or r.url
      if not seen[host] then
        seen[host] = true
        hosts[#hosts + 1] = host
      end
    end
  end
  return hosts
end

local function rewrite(task)
  local content = task:get_content()
  if not content or #content > settings.rewrite_max_size then return end
  rspamd_http.request({
    task = task,
    url = settings.url .. "/api/mail/rewrite",
    method = "post",
    body = content,
    headers = {
      ["Content-Type"] = "message/rfc822",
      ["Authorization"] = settings.api_key and ("Bearer " .. settings.api_key) or nil,
    },
    timeout = settings.timeout,
    callback = function(err, code, body, resp_headers)
      if err or code ~= 200 or not body then
        rspamd_logger.warnx(task, "%s: rewrite failed: %s %s", N, err, code)
        task:insert_result(settings.symbol_fail, 1.0, "rewrite")
        return
      end
      local count = tonumber(resp_headers and resp_headers["x-klio-rewritten"] or "0") or 0
      if count > 0 then
        task:set_message(body)
        task:insert_result(settings.symbol_rewritten, 1.0, tostring(count))
      end
    end,
  })
end

local function callback(task)
  if not settings.check_outbound and task:get_user() then return end

  local urls = collect_urls(task)
  local blocked = false

  local function after_check()
    if settings.rewrite and not (blocked and settings.action_on_block == "reject") then
      rewrite(task)
    end
  end

  if #urls == 0 then
    return after_check()
  end

  rspamd_http.request({
    task = task,
    url = settings.url .. "/api/check/batch",
    method = "post",
    body = ucl.to_format({
      urls = urls,
      timeoutMs = settings.scan_budget_ms,
      resolveRedirects = settings.resolve_redirects,
    }, "json-compact"),
    headers = headers(),
    timeout = settings.timeout,
    callback = function(err, code, body)
      if err or code ~= 200 then
        rspamd_logger.warnx(task, "%s: check failed: %s %s", N, err, code)
        task:insert_result(settings.symbol_fail, 1.0, err or tostring(code))
        return after_check()
      end
      local parser = ucl.parser()
      local ok, perr = parser:parse_string(body)
      if not ok then
        task:insert_result(settings.symbol_fail, 1.0, "bad json")
        rspamd_logger.warnx(task, "%s: bad json: %s", N, perr)
        return after_check()
      end
      local res = parser:get_object()
      local results = res.results or {}

      local bad = hosts_of(results, "BLOCK")
      if #bad > 0 then
        blocked = true
        task:insert_result(settings.symbol_block, 1.0, bad)
        if settings.action_on_block then
          task:set_pre_result(settings.action_on_block, settings.block_message, N)
        end
      end
      local suspicious = hosts_of(results, "WARN")
      if #suspicious > 0 then
        task:insert_result(settings.symbol_warn, 1.0, suspicious)
      end
      if (res.errors or 0) > 0 then
        task:insert_result(settings.symbol_fail, 1.0, string.format("%d errors", res.errors))
      end
      after_check()
    end,
  })
end

-- Configuration : section `klio { ... }` de rspamd.conf.local.
local opts = rspamd_config:get_all_opt(N)
if not opts then
  rspamd_logger.infox(rspamd_config, "%s: no configuration, module disabled", N)
  return
end
settings = lua_util.override_defaults(settings, opts)
settings.url = string.gsub(settings.url, "/+$", "")
for _, d in ipairs(settings.skip_domains or {}) do skip[string.lower(d)] = true end

local id = rspamd_config:register_symbol({
  name = "KLIO_CHECK",
  type = "callback",
  callback = callback,
  flags = "empty",
  augmentations = { string.format("timeout=%f", settings.timeout) },
})
local symbols = {
  { settings.symbol_block, settings.score_block, "Link to a site blocked by Klio" },
  { settings.symbol_warn, settings.score_warn, "Link to a site Klio considers suspicious" },
  { settings.symbol_fail, 0.0, "Klio check failed" },
  { settings.symbol_rewritten, 0.0, "Links rewritten to Klio protected links" },
}
for _, s in ipairs(symbols) do
  rspamd_config:register_symbol({ name = s[1], type = "virtual", parent = id, score = s[2] })
  rspamd_config:set_metric_symbol({ name = s[1], score = s[2], description = s[3], group = "klio" })
end
rspamd_logger.infox(rspamd_config, "%s: enabled, server %s, rewrite %s", N, settings.url, settings.rewrite)
