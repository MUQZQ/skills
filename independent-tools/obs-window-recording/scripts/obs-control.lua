local obs = obslua
local source_name = "CCS 目标窗口"
local work = script_path()
local request_path = work .. "request.json"
local response_path = work .. "response.json"
local last_id
local pending_id
local pending_action

local function respond(id, status, detail)
    local payload = obs.obs_data_create()
    obs.obs_data_set_string(payload, "id", id)
    obs.obs_data_set_string(payload, "status", status)
    obs.obs_data_set_string(payload, "detail", detail or "")
    if not obs.obs_data_save_json(payload, response_path) then
        obs.script_log(obs.LOG_ERROR, "无法写入录制控制结果")
    end
    obs.obs_data_release(payload)
end

local function window_settings(window)
    local settings = obs.obs_data_create()
    obs.obs_data_set_int(settings, "method", 2)
    obs.obs_data_set_int(settings, "priority", 1)
    obs.obs_data_set_bool(settings, "capture_audio", false)
    obs.obs_data_set_bool(settings, "cursor", true)
    obs.obs_data_set_bool(settings, "client_area", false)
    obs.obs_data_set_string(settings, "window", window or "")
    return settings
end

local function window_options()
    local properties = obs.obs_get_source_properties("window_capture")
    if properties == nil then return {} end
    local list = obs.obs_properties_get(properties, "window")
    local values = {}
    if list ~= nil then
        for i = 0, obs.obs_property_list_item_count(list) - 1 do
            local value = obs.obs_property_list_item_string(list, i)
            if value ~= "" and not obs.obs_property_list_item_disabled(list, i) then
                table.insert(values, value)
            end
        end
    end
    obs.obs_properties_destroy(properties)
    return values
end

local function bind_window(window)
    local matching = 0
    for _, value in ipairs(window_options()) do
        if value == window then matching = matching + 1 end
    end
    if matching ~= 1 then return "窗口选择项不存在或不唯一，请重新列出" end

    local scene_source = obs.obs_frontend_get_current_scene()
    if scene_source == nil then return "独立录制场景尚未加载" end
    local scene = obs.obs_scene_from_source(scene_source)
    local settings = window_settings(window)
    local source = obs.obs_get_source_by_name(source_name)
    if source == nil then
        source = obs.obs_source_create("window_capture", source_name, settings, nil)
        if source ~= nil then obs.obs_scene_add(scene, source) end
    else
        obs.obs_source_update(source, settings)
    end
    obs.obs_data_release(settings)
    if source ~= nil then obs.obs_source_release(source) end
    local item = obs.obs_scene_find_source(scene, source_name)
    if item ~= nil then
        local canvas = obs.obs_video_info()
        obs.obs_get_video_info(canvas)
        local size = obs.vec2()
        obs.vec2_set(size, canvas.base_width, canvas.base_height)
        obs.obs_sceneitem_set_bounds_type(item, obs.OBS_BOUNDS_SCALE_INNER)
        obs.obs_sceneitem_set_bounds_alignment(item, 0)
        obs.obs_sceneitem_set_bounds(item, size)
        obs.obs_sceneitem_set_alignment(item, 0)
        local position = obs.vec2()
        obs.vec2_set(position, canvas.base_width / 2, canvas.base_height / 2)
        obs.obs_sceneitem_set_pos(item, position)
    end
    obs.obs_source_release(scene_source)
    if item == nil then return "无法绑定窗口采集源" end
    for channel = 1, 6 do obs.obs_set_output_source(channel, nil) end
end

local function require_window()
    local source = obs.obs_get_source_by_name(source_name)
    if source == nil then return "请先绑定并预览目标窗口" end
    local ready = obs.obs_source_get_width(source) > 0 and obs.obs_source_get_height(source) > 0
    obs.obs_source_release(source)
    if not ready then return "目标窗口尚未可见，请确认未最小化并刷新预览" end
end

local function on_event(event)
    if not pending_id then return end
    local detail
    if event == obs.OBS_FRONTEND_EVENT_RECORDING_STARTED and pending_action == "start" then
        detail = "正在录制"
    elseif event == obs.OBS_FRONTEND_EVENT_RECORDING_STOPPED and pending_action == "stop" then
        detail = obs.obs_frontend_get_last_recording() or ""
    elseif event == obs.OBS_FRONTEND_EVENT_SCREENSHOT_TAKEN and pending_action == "preview" then
        detail = obs.obs_frontend_get_last_screenshot() or ""
    else
        return
    end
    respond(pending_id, "ok", detail)
    pending_id, pending_action = nil, nil
end

local function process(id, action, window)
    if action == "status" then
        respond(id, "ok", obs.obs_frontend_recording_active() and "正在录制" or "未录制")
        return
    end
    if pending_id then return "OBS 上一条命令仍在处理" end
    if action == "stop" then
        if not obs.obs_frontend_recording_active() then return "当前未录制" end
        pending_id, pending_action = id, action
        obs.obs_frontend_recording_stop()
        return
    end
    if obs.obs_frontend_recording_active() then return "正在录制，请先停止" end
    if action == "windows" then
        respond(id, "ok", table.concat(window_options(), "\n"))
    elseif action == "bind" then
        local issue = bind_window(window)
        if issue then return issue end
        respond(id, "ok", window)
    elseif action == "preview" or action == "start" then
        local issue = require_window()
        if issue then return issue end
        pending_id, pending_action = id, action
        if action == "preview" then
            obs.obs_frontend_take_screenshot()
        else
            obs.obs_frontend_recording_start()
        end
    else
        return "未知录制命令"
    end
end

local function poll()
    local file = io.open(request_path, "rb")
    if file == nil then return end
    file:close()
    local request = obs.obs_data_create_from_json_file(request_path)
    if request == nil then return end
    local id = obs.obs_data_get_string(request, "id")
    local action = obs.obs_data_get_string(request, "action")
    local window = obs.obs_data_get_string(request, "window")
    obs.obs_data_release(request)
    if id == "" or id == last_id then return end
    last_id = id
    local ok, issue = pcall(process, id, action, window)
    if not ok or issue then
        if pending_id == id then pending_id, pending_action = nil, nil end
        respond(id, "error", tostring(issue))
    end
end

function script_description()
    return "CCS 独立录制实例的本地文件控制"
end

function script_load()
    obs.obs_frontend_add_event_callback(on_event)
    obs.timer_add(poll, 200)
end

function script_unload()
    obs.timer_remove(poll)
    obs.obs_frontend_remove_event_callback(on_event)
end

