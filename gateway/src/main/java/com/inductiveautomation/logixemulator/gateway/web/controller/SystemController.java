package com.inductiveautomation.logixemulator.gateway.web.controller;

import com.inductiveautomation.ignition.gateway.dataroutes.RequestContext;
import com.inductiveautomation.logixemulator.gateway.DeviceRegistry;
import com.inductiveautomation.logixemulator.gateway.web.GatewayAuthHelper;
import com.inductiveautomation.logixemulator.gateway.web.RateLimiter;
import org.json.JSONException;
import org.json.JSONObject;

import jakarta.servlet.http.HttpServletResponse;
import java.lang.management.ManagementFactory;
import java.lang.management.MemoryUsage;

/**
 * Handles system-level endpoints: health check, system stats and auth status.
 */
public class SystemController {

    private final DeviceRegistry registry;
    private final RateLimiter readRateLimiter;

    public SystemController(DeviceRegistry registry) {
        this(registry, new RateLimiter(Integer.MAX_VALUE, Integer.MAX_VALUE, java.util.concurrent.TimeUnit.HOURS.toMillis(1)));
    }

    public SystemController(DeviceRegistry registry, RateLimiter readRateLimiter) {
        this.registry = registry;
        this.readRateLimiter = readRateLimiter;
    }

    // -------------------------------------------------------------------------
    // Handlers
    // -------------------------------------------------------------------------

    public JSONObject handleHealthCheck(RequestContext ctx, HttpServletResponse resp) throws JSONException {
        return new JSONObject().put("status", "ok").put("service", "logix-file-upload");
    }

    /**
     * System stats — CPU usage, RAM usage, device count, module version.
     */
    public JSONObject handleSystemStats(RequestContext ctx, HttpServletResponse resp) throws JSONException {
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

        var osBean = ManagementFactory.getOperatingSystemMXBean();
        double cpuPercent = 0;

        try {
            if (osBean instanceof com.sun.management.OperatingSystemMXBean sunBean) {
                cpuPercent = sunBean.getCpuLoad() * 100;
                if (cpuPercent < 0) {
                    cpuPercent = 0;
                }

                long ramTotal = sunBean.getTotalMemorySize();
                long ramFree = sunBean.getFreeMemorySize();
                result.put("ramUsage", ramTotal - ramFree);
                result.put("ramTotal", ramTotal);
            } else {
                MemoryUsage heap = ManagementFactory.getMemoryMXBean().getHeapMemoryUsage();
                result.put("ramUsage", heap.getUsed());
                result.put("ramTotal", heap.getMax());

                double loadAvg = osBean.getSystemLoadAverage();
                if (loadAvg >= 0) {
                    cpuPercent = Math.min((loadAvg / osBean.getAvailableProcessors()) * 100, 100);
                }
            }
        } catch (Exception e) {
            MemoryUsage heap = ManagementFactory.getMemoryMXBean().getHeapMemoryUsage();
            result.put("ramUsage", heap.getUsed());
            result.put("ramTotal", heap.getMax());
        }

        return result.put("success", true)
            .put("cpuUsage", Math.round(cpuPercent * 10) / 10.0)
            .put("moduleVersion", "11.2.1")
            .put("deviceCount", registry.getRegisteredDevices().size());
    }

    public JSONObject handleAuthStatus(RequestContext ctx, HttpServletResponse resp) throws JSONException {
        boolean isAuth = GatewayAuthHelper.isGatewayAuthenticated(ctx);
        return new JSONObject()
            .put("authenticated", isAuth)
            .put("loginUrl", "/web/login");
    }

    /**
     * Auth check endpoint — returns 200 if authenticated, 401 if not.
     */
    public JSONObject handleAuthCheck(RequestContext ctx, HttpServletResponse resp) throws JSONException {
        if (!GatewayAuthHelper.isGatewayAuthenticated(ctx)) {
            resp.setStatus(HttpServletResponse.SC_UNAUTHORIZED);
            return new JSONObject().put("authenticated", false);
        }
        return new JSONObject().put("authenticated", true);
    }
}
