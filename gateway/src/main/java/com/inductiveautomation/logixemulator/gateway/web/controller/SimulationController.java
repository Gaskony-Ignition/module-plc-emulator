package com.inductiveautomation.logixemulator.gateway.web.controller;

import com.inductiveautomation.ignition.gateway.dataroutes.RequestContext;
import com.inductiveautomation.logixemulator.gateway.address.AddressPolicy;
import com.inductiveautomation.logixemulator.gateway.address.RockwellLogixPolicy;
import com.inductiveautomation.logixemulator.gateway.device.LogixEmulatorDevice;
import com.inductiveautomation.logixemulator.gateway.device.TagWriteDispatcher;
import com.inductiveautomation.logixemulator.gateway.web.DeviceFileManager;
import com.inductiveautomation.logixemulator.gateway.web.GatewayAuthHelper;
import com.inductiveautomation.logixemulator.gateway.web.RateLimiter;
import com.inductiveautomation.logixemulator.gateway.web.TagTreeBuilder;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import jakarta.servlet.http.HttpServletResponse;
import java.util.Optional;

/**
 * Handles tag value writes and simulation enable/disable operations.
 */
public class SimulationController {

    private static final Logger logger = LoggerFactory.getLogger(SimulationController.class);

    private final DeviceFileManager deviceManager;
    private final RateLimiter writeRateLimiter;
    private final RateLimiter readRateLimiter;

    /** Vendor addressing policy — maps the browse-tree (slash) path clients send to canonical NodeIds. */
    private final AddressPolicy policy = new RockwellLogixPolicy();

    public SimulationController(DeviceFileManager deviceManager, RateLimiter writeRateLimiter) {
        this(deviceManager, writeRateLimiter, new RateLimiter(Integer.MAX_VALUE, Integer.MAX_VALUE, java.util.concurrent.TimeUnit.HOURS.toMillis(1)));
    }

    public SimulationController(DeviceFileManager deviceManager, RateLimiter writeRateLimiter, RateLimiter readRateLimiter) {
        this.readRateLimiter = readRateLimiter;
        this.deviceManager = deviceManager;
        this.writeRateLimiter = writeRateLimiter;
    }

    // -------------------------------------------------------------------------
    // Private helpers
    // -------------------------------------------------------------------------

    /**
     * Convert a browse-tree (slash-notation) tag path from the web UI into the canonical OPC-UA
     * NodeId identifier the address space assigns (v10 C1 — ADDRESSING.md §2.2). The cosmetic
     * browse folders are dropped: a {@code Controller:Global/} path resolves to the bare identifier
     * and a {@code Programs/<Prog>/} path resolves to the {@code Program:<Prog>.} selector form.
     *
     * <ul>
     *   <li>{@code Controller:Global/Motor1/Speed} -&gt; {@code Motor1.Speed}</li>
     *   <li>{@code Programs/MainProgram/Counter} -&gt; {@code Program:MainProgram.Counter}</li>
     *   <li>{@code Controller:Global} (bulk scope) -&gt; {@code ""} — the controller-scope
     *       selector; scope membership is decided by {@code AddressPolicy.matchesScope}, which
     *       treats the empty selector as "every non-program tag"</li>
     *   <li>{@code Programs} (bulk scope) -&gt; {@code Program:} (every program-scoped tag)</li>
     *   <li>{@code Programs/MainProgram} (bulk scope) -&gt; {@code Program:MainProgram}</li>
     * </ul>
     */
    String convertToNodeIdPath(String tagPath) {
        if (tagPath == null) {
            return null;
        }

        String controllerFolder = policy.controllerBrowseFolder();
        String programsFolder = policy.programsBrowseFolder();

        if (tagPath.equals(controllerFolder)) {
            // Bulk "all controller tags" scope. Controller identifiers are bare, so the scope
            // selector is empty; matchesScope() gives it "not program-scoped" semantics.
            return policy.controllerScopePrefix();
        }
        if (tagPath.startsWith(controllerFolder + "/")) {
            String rest = tagPath.substring((controllerFolder + "/").length());
            return rest.replace("/", ".");
        }

        if (tagPath.equals(programsFolder)) {
            // Bulk "all programs" scope -> the generic Program: selector.
            return policy.allProgramsScopeSelector();
        }
        if (tagPath.startsWith(programsFolder + "/")) {
            String rest = tagPath.substring((programsFolder + "/").length());
            int slash = rest.indexOf('/');
            if (slash < 0) {
                // "Programs/<Prog>" bulk scope -> "Program:<Prog>".
                return policy.programScopePrefix(rest);
            }
            String programName = rest.substring(0, slash);
            String remainder = rest.substring(slash + 1).replace("/", ".");
            return policy.join(policy.programScopePrefix(programName), remainder);
        }

        return tagPath.replace("/", ".");
    }

    /** One tag-tree index per device, rebuilt only when the device's parsed data is replaced (a reload). */
    private final java.util.Map<String, Object[]> treeCache = new java.util.concurrent.ConcurrentHashMap<>();

    private boolean typeFolder(LogixEmulatorDevice device, String path) throws JSONException {
        typeShown(device, path); // makes sure the cached tree is current
        Object[] cached = treeCache.get(device.getName());
        return cached != null && ((TagTreeBuilder) cached[1]).isFolder(path);
    }

    private String typeShown(LogixEmulatorDevice device, String path) throws JSONException {
        com.google.gson.JsonObject data = device.getParsedData();
        if (data == null) {
            return null;
        }
        Object[] cached = treeCache.get(device.getName());
        TagTreeBuilder tree;
        if (cached != null && cached[0] == data) {
            tree = (TagTreeBuilder) cached[1];
        } else {
            tree = new TagTreeBuilder(data);
            // forget the trees of devices that have been deleted, so the cache cannot grow without end
            treeCache.keySet().removeIf(n -> deviceManager.findDeviceByName(n).isEmpty());
            treeCache.put(device.getName(), new Object[] {data, tree});
        }
        return tree.dataTypeOf(path);
    }

    /**
     * For an element address that names an array but not a real element (wrong number of indices, an index past the
     * end), the sentence saying what the valid range is; otherwise null.
     */
    private String elementProblem(LogixEmulatorDevice device, String tagPath) throws JSONException {
        // every bracketed segment is an array reference, at any depth: Pump[1]/Names[2]
        StringBuilder walked = new StringBuilder();
        for (String segment : tagPath.split("/")) {
            if (walked.length() > 0) {
                walked.append('/');
            }
            int open = segment.indexOf('[');
            int close = segment.indexOf(']', open + 1);
            if (open < 0 || close < 0) {
                walked.append(segment);
                continue;
            }
            String base = walked + segment.substring(0, open);
            walked.append(segment);
            String shown = typeShown(device, base);
            if (shown == null || !shown.endsWith("]")) {
                continue;
            }
            String[] dims = shown.substring(shown.indexOf('[') + 1, shown.length() - 1).split(",");
            String[] given = segment.substring(open + 1, close).split(",");
            StringBuilder valid = new StringBuilder();
            for (int i = 0; i < dims.length; i++) {
                valid.append(i == 0 ? "" : ",").append("0..").append(Integer.parseInt(dims[i].trim()) - 1);
            }
            if (given.length != dims.length) {
                return "'" + base + "' is an array " + shown + ", so an element needs " + dims.length + " index(es): "
                    + base + "[" + valid + "].";
            }
            for (int i = 0; i < dims.length; i++) {
                int idx;
                try {
                    idx = Integer.parseInt(given[i].trim());
                } catch (NumberFormatException e) {
                    return null;
                }
                if (idx < 0 || idx >= Integer.parseInt(dims[i].trim())) {
                    return "Index out of range: '" + base + "' is " + shown + ", so the valid elements are " + base + "[" + valid + "].";
                }
            }
        }
        return null;
    }

    private static final java.util.regex.Pattern ELEMENT = java.util.regex.Pattern.compile("^(.*)\\[(\\d+)\\]$");

    /**
     * Logix addresses bit n of a BOOL array as {@code Tag[n]}; the emulator's nodes are DWORD-packed
     * ({@code Tag[word].bit}, ADDRESSING.md 3.8). Rewrites the first form to the second for a BOOL array.
     */
    private String logixBoolElementAsBit(LogixEmulatorDevice device, String tagPath) throws JSONException {
        java.util.regex.Matcher m = ELEMENT.matcher(tagPath);
        if (!m.matches() || device.getParsedData() == null) {
            return tagPath;
        }
        String array = typeShown(device, m.group(1));
        if (array == null || !array.toUpperCase().startsWith("BOOL[")) {
            return tagPath;
        }
        int n = Integer.parseInt(m.group(2));
        return m.group(1) + "[" + (n / 32) + "]." + (n % 32);
    }

    private JSONObject validateDeviceName(String deviceName, HttpServletResponse resp) throws JSONException {
        return DeviceConfigService.validateDeviceName(deviceName, resp);
    }

    // -------------------------------------------------------------------------
    // Handlers
    // -------------------------------------------------------------------------

    /**
     * Write a value to a tag in the OPC-UA address space.
     * Request body: { "tagPath": "Controller:Global/MyTag", "value": "123" }
     */
    public JSONObject handleWriteTag(RequestContext ctx, HttpServletResponse resp) throws JSONException {
        try {
            if (!GatewayAuthHelper.requireAdminRole(ctx, resp)) {
                return null;
            }
        } catch (Exception e) {
            resp.setStatus(HttpServletResponse.SC_INTERNAL_SERVER_ERROR);
            return null;
        }

        JSONObject result = new JSONObject();

        try {
            if (!GatewayAuthHelper.requireCSRFToken(ctx, resp)) {
                return null;
            }
        } catch (Exception e) {
            resp.setStatus(HttpServletResponse.SC_FORBIDDEN);
            return result.put("success", false).put("error", "CSRF validation failed");
        }

        JSONObject limited = GatewayAuthHelper.rateLimited(writeRateLimiter, ctx, resp);
        if (limited != null) {
            return limited;
        }

        String deviceName = ctx.getParameter("name");

        JSONObject nameError = validateDeviceName(deviceName, resp);
        if (nameError != null) {
            return nameError;
        }

        Optional<LogixEmulatorDevice> deviceOpt = deviceManager.findDeviceByName(deviceName);
        if (deviceOpt.isEmpty()) {
            resp.setStatus(HttpServletResponse.SC_NOT_FOUND);
            return result.put("success", false).put("error", "Device not found: " + deviceName);
        }

        try {
            String body = GatewayAuthHelper.readRequestContent(ctx, 10 * 1024);
            JSONObject requestJson = new JSONObject(body);

            String tagPath = requestJson.optString("tagPath", null);
            String valueStr = requestJson.optString("value", null);

            if (tagPath == null || tagPath.trim().isEmpty()) {
                resp.setStatus(HttpServletResponse.SC_BAD_REQUEST);
                return result.put("success", false).put("error", "tagPath required");
            }

            if (valueStr == null) {
                resp.setStatus(HttpServletResponse.SC_BAD_REQUEST);
                return result.put("success", false).put("error", "value required");
            }

            LogixEmulatorDevice device = deviceOpt.get();
            String opcuaPath = convertToNodeIdPath(logixBoolElementAsBit(device, tagPath));
            TagWriteDispatcher.WriteResult writeResult;
            try {
                // the text is converted against the tag's own data type; any dataType in the body is ignored
                writeResult = device.writeTagValue(opcuaPath, valueStr);
            } catch (IllegalArgumentException badValue) {
                resp.setStatus(HttpServletResponse.SC_BAD_REQUEST);
                return result.put("success", false).put("error", badValue.getMessage());
            }

            switch (writeResult) {
                case SUCCESS -> {
                    return result.put("success", true)
                        .put("message", "Tag value written successfully")
                        .put("tagPath", tagPath)
                        .put("value", valueStr);
                }
                case READ_ONLY -> {
                    // FIX-2: distinguish "read-only" from "not found" so callers get an
                    // actionable 403 rather than a confusing 404 for a tag that does exist.
                    resp.setStatus(HttpServletResponse.SC_FORBIDDEN);
                    return result.put("success", false)
                        .put("error", "Tag '" + tagPath + "' is read-only and cannot be written");
                }
                default -> {
                    String outOfRange = elementProblem(device, tagPath);
                    if (outOfRange != null) {
                        resp.setStatus(HttpServletResponse.SC_BAD_REQUEST);
                        return result.put("success", false).put("error", outOfRange);
                    }
                    String shown = typeShown(device, tagPath);
                    if (shown != null && shown.endsWith("]")) {
                        String base = shown.substring(0, shown.indexOf('['));
                        String dims = shown.substring(shown.indexOf('[') + 1, shown.length() - 1);
                        // One index per dimension: a 3-D array's element is Cube[0,0,0], and Cube[0,0] is refused.
                        String first = "[" + "0,".repeat(dims.split(",").length - 1) + "0]";
                        boolean expands = typeFolder(device, tagPath);
                        String example = tagPath + first + ("BOOL".equalsIgnoreCase(base) ? ".0" : "");
                        resp.setStatus(HttpServletResponse.SC_BAD_REQUEST);
                        String how = !expands
                            ? "The page lists it as one row and has no row for an element: use the gateway's Quick Client "
                                + "(OPC > Quick Client), or POST the element's path to this route."
                            : "Open its folder in the Tag Browser and write an element row"
                                + ("STRING".equalsIgnoreCase(base) ? "" : "'s member (for example '" + tagPath + first + "/<member>')")
                                + ", or POST that element's path to this route.";
                        return result.put("success", false)
                            .put("error", "'" + tagPath + "' is an array (" + shown + ") and cannot be written as a whole. "
                                + (expands ? "" : "Write one element, for example '" + example + "'. ") + how);
                    }
                    resp.setStatus(HttpServletResponse.SC_NOT_FOUND);
                    return result.put("success", false)
                        .put("error", "Tag not found or write failed: " + tagPath);
                }
            }

        } catch (Exception e) {
            logger.error("Error writing tag value", e);
            resp.setStatus(HttpServletResponse.SC_INTERNAL_SERVER_ERROR);
            return result.put("success", false).put("error", "An internal error occurred while writing tag value");
        }
    }

    /**
     * Toggle simulation for a specific tag.
     * Request body: { "tagPath": "Controller:Global/MyTag", "enabled": true, "pattern": "sine" }
     */
    public JSONObject handleToggleTagSimulation(RequestContext ctx, HttpServletResponse resp) throws JSONException {
        try {
            if (!GatewayAuthHelper.requireAdminRole(ctx, resp)) {
                return null;
            }
        } catch (Exception e) {
            resp.setStatus(HttpServletResponse.SC_INTERNAL_SERVER_ERROR);
            return null;
        }

        JSONObject result = new JSONObject();

        try {
            if (!GatewayAuthHelper.requireCSRFToken(ctx, resp)) {
                return null;
            }
        } catch (Exception e) {
            resp.setStatus(HttpServletResponse.SC_FORBIDDEN);
            return result.put("success", false).put("error", "CSRF validation failed");
        }

        JSONObject limited = GatewayAuthHelper.rateLimited(writeRateLimiter, ctx, resp);
        if (limited != null) {
            return limited;
        }

        String deviceName = ctx.getParameter("name");

        JSONObject nameError = validateDeviceName(deviceName, resp);
        if (nameError != null) {
            return nameError;
        }

        Optional<LogixEmulatorDevice> deviceOpt = deviceManager.findDeviceByName(deviceName);
        if (deviceOpt.isEmpty()) {
            resp.setStatus(HttpServletResponse.SC_NOT_FOUND);
            return result.put("success", false).put("error", "Device not found: " + deviceName);
        }

        LogixEmulatorDevice device = deviceOpt.get();

        if (!device.isSimulationEngineAvailable()) {
            resp.setStatus(HttpServletResponse.SC_CONFLICT);
            return result.put("success", false)
                .put("error", "Simulation is disabled for this device. Enable the "
                    + "\"Enable Simulation\" setting in the device configuration first.");
        }

        try {
            String body = GatewayAuthHelper.readRequestContent(ctx, 10 * 1024);
            JSONObject requestJson = new JSONObject(body);

            String tagPath = requestJson.optString("tagPath", null);
            if (tagPath == null || tagPath.trim().isEmpty()) {
                resp.setStatus(HttpServletResponse.SC_BAD_REQUEST);
                return result.put("success", false).put("error", "tagPath required");
            }

            // The simulation engine keys its per-tag registry off the *live* OPC-UA
            // NodeId identifier, which AddressSpaceBuilder always constructs in DOT
            // notation (e.g. "Controller:Global.RampInt") — never the slash notation
            // ("Controller:Global/RampInt") this endpoint receives from clients. Without
            // this conversion the registry and the engine's per-tick node lookup use
            // different keys and never match, so a tag can be "registered" (API reports
            // success) while its OPC-UA node value never updates (defect B3).
            String opcuaPath = convertToNodeIdPath(tagPath);

            String pattern = requestJson.optString("pattern", null);
            boolean enabled;

            // FIX-2 part 2: refuse to arm simulation on a read-only tag before the engine
            // ever starts writing to it on tick — the engine writes directly to the node and,
            // like the REST write path (handleWriteTag), never itself consults AccessLevel.
            // "Would enable" covers both the explicit enabled:true form and the bare toggle
            // form (which flips whatever the tag's current simulation state is).
            boolean wouldEnable = requestJson.has("enabled")
                ? requestJson.getBoolean("enabled")
                : !device.isTagSimulated(opcuaPath);

            if (wouldEnable && device.isTagReadOnly(opcuaPath)) {
                resp.setStatus(HttpServletResponse.SC_FORBIDDEN);
                return result.put("success", false)
                    .put("error", "Tag '" + tagPath + "' is read-only and cannot be simulated");
            }

            if (requestJson.has("enabled")) {
                enabled = requestJson.getBoolean("enabled");
                if (enabled) {
                    if (pattern != null && !pattern.isEmpty()) {
                        device.enableTagSimulation(opcuaPath, pattern);
                    } else {
                        device.enableTagSimulation(opcuaPath);
                    }
                } else {
                    device.disableTagSimulation(opcuaPath);
                }
            } else {
                Boolean newState = device.toggleTagSimulation(opcuaPath);
                enabled = newState != null && newState;

                if (enabled && pattern != null && !pattern.isEmpty()) {
                    device.enableTagSimulation(opcuaPath, pattern);
                }
            }

            return result.put("success", true)
                .put("tagPath", tagPath)
                .put("simulationEnabled", enabled)
                .put("pattern", device.getTagSimulationPattern(opcuaPath))
                .put("simulatedTagCount", device.getSimulatedTagCount());

        } catch (Exception e) {
            logger.error("Error toggling tag simulation", e);
            resp.setStatus(HttpServletResponse.SC_INTERNAL_SERVER_ERROR);
            return result.put("success", false).put("error", "An internal error occurred while toggling simulation");
        }
    }

    /**
     * Get list of all tags that have simulation enabled for a device.
     */
    public JSONObject handleGetSimulatedTags(RequestContext ctx, HttpServletResponse resp) throws JSONException {
        try {
            if (!GatewayAuthHelper.requireAuthentication(ctx, resp)) {
                return null;
            }
        } catch (Exception e) {
            resp.setStatus(HttpServletResponse.SC_INTERNAL_SERVER_ERROR);
            return null;
        }

        JSONObject limited = GatewayAuthHelper.rateLimited(readRateLimiter, ctx, resp);
        if (limited != null) {
            return limited;
        }

        JSONObject result = new JSONObject();
        String deviceName = ctx.getParameter("name");

        JSONObject nameError = validateDeviceName(deviceName, resp);
        if (nameError != null) {
            return nameError;
        }

        Optional<LogixEmulatorDevice> deviceOpt = deviceManager.findDeviceByName(deviceName);
        if (deviceOpt.isEmpty()) {
            resp.setStatus(HttpServletResponse.SC_NOT_FOUND);
            return result.put("success", false).put("error", "Device not found: " + deviceName);
        }

        LogixEmulatorDevice device = deviceOpt.get();

        JSONArray simulatedTags = new JSONArray();
        for (String tagPath : device.getSimulatedTags()) {
            JSONObject tagInfo = new JSONObject();
            // Same slash paths the tag routes use, so a page can match a simulated tag to a row.
            tagInfo.put("path", policy.toBrowsePath(tagPath));
            tagInfo.put("pattern", device.getTagSimulationPattern(tagPath));
            simulatedTags.put(tagInfo);
        }

        return result.put("success", true)
            .put("deviceName", deviceName)
            .put("simulationEngineAvailable", device.isSimulationEngineAvailable())
            .put("simulatedTags", simulatedTags)
            .put("count", simulatedTags.length());
    }

    /**
     * Enable/disable simulation for all tags matching a scope prefix.
     * Request body: { "scope": "Controller:Global", "enabled": true }
     */
    public JSONObject handleBulkSimulationByScope(RequestContext ctx, HttpServletResponse resp) throws JSONException {
        try {
            if (!GatewayAuthHelper.requireAdminRole(ctx, resp)) {
                return null;
            }
        } catch (Exception e) {
            resp.setStatus(HttpServletResponse.SC_INTERNAL_SERVER_ERROR);
            return null;
        }

        JSONObject result = new JSONObject();

        try {
            if (!GatewayAuthHelper.requireCSRFToken(ctx, resp)) {
                return null;
            }
        } catch (Exception e) {
            resp.setStatus(HttpServletResponse.SC_FORBIDDEN);
            return result.put("success", false).put("error", "CSRF validation failed");
        }

        JSONObject limited = GatewayAuthHelper.rateLimited(writeRateLimiter, ctx, resp);
        if (limited != null) {
            return limited;
        }

        String deviceName = ctx.getParameter("name");

        JSONObject nameError = validateDeviceName(deviceName, resp);
        if (nameError != null) {
            return nameError;
        }

        Optional<LogixEmulatorDevice> deviceOpt = deviceManager.findDeviceByName(deviceName);
        if (deviceOpt.isEmpty()) {
            resp.setStatus(HttpServletResponse.SC_NOT_FOUND);
            return result.put("success", false).put("error", "Device not found: " + deviceName);
        }

        LogixEmulatorDevice device = deviceOpt.get();
        if (!device.isSimulationEngineAvailable()) {
            resp.setStatus(HttpServletResponse.SC_CONFLICT);
            return result.put("success", false)
                .put("error", "Simulation is disabled for this device. Enable the "
                    + "\"Enable Simulation\" setting in the device configuration first.");
        }

        try {
            String body = GatewayAuthHelper.readRequestContent(ctx, 10 * 1024);
            JSONObject requestJson = new JSONObject(body);
            String scope = requestJson.optString("scope", null);
            boolean enabled = requestJson.optBoolean("enabled", true);

            if (scope == null || scope.trim().isEmpty()) {
                resp.setStatus(HttpServletResponse.SC_BAD_REQUEST);
                return result.put("success", false).put("error", "scope required");
            }

            // Convert the browse-tree scope to a canonical scope selector before handing it to
            // the device (defect B3 lineage): "Controller:Global" -> "" (controller scope),
            // "Programs" -> "Program:", "Programs/MainProgram" -> "Program:MainProgram". Scope
            // membership against canonical NodeIds is decided by AddressPolicy.matchesScope in
            // TagSimulationFacade.
            String opcuaScope = convertToNodeIdPath(scope);

            // FIX-2 part 2: read-only tags within the scope are skipped (not simulated) rather
            // than failing the whole bulk operation — skippedReadOnly tells the caller some
            // matched tags were silently excluded.
            int skippedReadOnly = 0;
            if (enabled) {
                skippedReadOnly = device.enableSimulationByScope(opcuaScope);
            } else {
                device.disableSimulationByScope(opcuaScope);
            }

            return result.put("success", true)
                .put("scope", scope)
                .put("enabled", enabled)
                .put("simulatedTagCount", device.getSimulatedTagCount())
                .put("skippedReadOnly", skippedReadOnly);

        } catch (Exception e) {
            logger.error("Error in bulk simulation by scope", e);
            resp.setStatus(HttpServletResponse.SC_INTERNAL_SERVER_ERROR);
            return result.put("success", false).put("error", "An internal error occurred during bulk simulation");
        }
    }

    /**
     * Enable/disable simulation for all tags.
     * Request body: { "enabled": true }
     */
    public JSONObject handleBulkSimulationAll(RequestContext ctx, HttpServletResponse resp) throws JSONException {
        try {
            if (!GatewayAuthHelper.requireAdminRole(ctx, resp)) {
                return null;
            }
        } catch (Exception e) {
            resp.setStatus(HttpServletResponse.SC_INTERNAL_SERVER_ERROR);
            return null;
        }

        JSONObject result = new JSONObject();

        try {
            if (!GatewayAuthHelper.requireCSRFToken(ctx, resp)) {
                return null;
            }
        } catch (Exception e) {
            resp.setStatus(HttpServletResponse.SC_FORBIDDEN);
            return result.put("success", false).put("error", "CSRF validation failed");
        }

        JSONObject limited = GatewayAuthHelper.rateLimited(writeRateLimiter, ctx, resp);
        if (limited != null) {
            return limited;
        }

        String deviceName = ctx.getParameter("name");

        JSONObject nameError = validateDeviceName(deviceName, resp);
        if (nameError != null) {
            return nameError;
        }

        Optional<LogixEmulatorDevice> deviceOpt = deviceManager.findDeviceByName(deviceName);
        if (deviceOpt.isEmpty()) {
            resp.setStatus(HttpServletResponse.SC_NOT_FOUND);
            return result.put("success", false).put("error", "Device not found: " + deviceName);
        }

        LogixEmulatorDevice device = deviceOpt.get();
        if (!device.isSimulationEngineAvailable()) {
            resp.setStatus(HttpServletResponse.SC_CONFLICT);
            return result.put("success", false)
                .put("error", "Simulation is disabled for this device. Enable the "
                    + "\"Enable Simulation\" setting in the device configuration first.");
        }

        try {
            String body = GatewayAuthHelper.readRequestContent(ctx, 10 * 1024);
            JSONObject requestJson = new JSONObject(body);
            boolean enabled = requestJson.optBoolean("enabled", true);

            int skippedReadOnly = 0;
            if (enabled) {
                skippedReadOnly = device.enableAllSimulation();
            } else {
                device.disableAllSimulation();
            }

            return result.put("success", true)
                .put("enabled", enabled)
                .put("simulatedTagCount", device.getSimulatedTagCount())
                .put("skippedReadOnly", skippedReadOnly);

        } catch (Exception e) {
            logger.error("Error in bulk simulation all", e);
            resp.setStatus(HttpServletResponse.SC_INTERNAL_SERVER_ERROR);
            return result.put("success", false).put("error", "An internal error occurred during bulk simulation");
        }
    }
}
