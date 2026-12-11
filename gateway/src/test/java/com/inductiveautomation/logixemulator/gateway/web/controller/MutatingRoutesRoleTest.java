package com.inductiveautomation.logixemulator.gateway.web.controller;

import com.google.common.collect.ImmutableList;
import com.inductiveautomation.ignition.common.auth.web.WebAuthUser;
import com.inductiveautomation.ignition.common.auth.web.WebAuthUserContext;
import com.inductiveautomation.ignition.gateway.dataroutes.RequestContext;
import com.inductiveautomation.ignition.gateway.web.session.WebUiSession;
import com.inductiveautomation.logixemulator.gateway.DeviceRegistry;
import com.inductiveautomation.logixemulator.gateway.web.DeviceFileManager;
import com.inductiveautomation.logixemulator.gateway.web.RateLimiter;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpSession;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.mockito.Mock;
import org.mockito.MockedStatic;
import org.mockito.junit.jupiter.MockitoExtension;

import java.io.PrintWriter;
import java.io.StringWriter;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * Every route that changes state requires the Administrator role: the real controller
 * handlers are called, and only the Gateway session lookup and the servlet request/response
 * around them are faked. A signed-in non-admin gets 403 and nothing behind the gate is touched;
 * an admin gets past the gate (proved by reaching the next check, the write rate limiter).
 */
@ExtendWith(MockitoExtension.class)
class MutatingRoutesRoleTest {

    /** The seven handlers behind requireAdminRole, each driven through its real controller. */
    enum MutatingRoute {
        UPLOAD, DELETE, REVERT, TAG_WRITE, TAG_SIMULATE, SIMULATION_SCOPE, SIMULATION_ALL
    }

    @Mock DeviceFileManager deviceManager;
    @Mock DeviceRegistry registry;
    @Mock RateLimiter readLimiter;
    @Mock RateLimiter writeLimiter;
    @Mock RateLimiter.RateLimitResult denied;
    @Mock RequestContext ctx;
    @Mock HttpServletRequest request;
    @Mock HttpServletResponse resp;
    @Mock HttpSession session;

    MockedStatic<WebUiSession> webUiSession;
    StringWriter body;

    @BeforeEach
    void setUp() throws Exception {
        webUiSession = mockStatic(WebUiSession.class);
        lenient().when(ctx.getRequest()).thenReturn(request);
        body = new StringWriter();
        lenient().when(resp.getWriter()).thenReturn(new PrintWriter(body));
        // Signed in as far as the module's existing "is anyone signed in" check goes.
        lenient().when(request.getSession(false)).thenReturn(session);
        lenient().when(session.getAttribute("user")).thenReturn("someone");
        lenient().when(request.getHeader("X-Requested-With")).thenReturn("XMLHttpRequest");
        // Past the role gate every handler reaches a rate limiter; denying it ends the call there.
        lenient().when(denied.isAllowed()).thenReturn(false);
        lenient().when(readLimiter.checkRequest(any(), any())).thenReturn(denied);
        lenient().when(writeLimiter.checkRequest(any(), any())).thenReturn(denied);
    }

    @AfterEach
    void tearDown() {
        webUiSession.close();
    }

    private void signInWithRoles(String... roles) {
        WebAuthUser user = WebAuthUser.builder().id("1").userName("u")
            .roles(ImmutableList.copyOf(roles)).build();
        WebAuthUserContext userContext = mock(WebAuthUserContext.class);
        when(userContext.getWebAuthUser()).thenReturn(Optional.of(user));
        WebUiSession webSession = mock(WebUiSession.class);
        when(webSession.getUserContext()).thenReturn(userContext);
        webUiSession.when(() -> WebUiSession.find(ctx)).thenReturn((Optional) Optional.of(webSession));
    }

    private void noGatewaySession() {
        webUiSession.when(() -> WebUiSession.find(ctx)).thenReturn((Optional) Optional.empty());
    }

    private Object call(MutatingRoute route) throws JSONException {
        DeviceController devices = new DeviceController(deviceManager, registry, readLimiter, writeLimiter);
        SimulationController simulation = new SimulationController(deviceManager, writeLimiter);
        VersionController versions = new VersionController(deviceManager, readLimiter, writeLimiter);
        return switch (route) {
            case UPLOAD -> devices.handleFileUpload(ctx, resp);
            case DELETE -> devices.handleDeleteFile(ctx, resp);
            case REVERT -> versions.handleRevertVersion(ctx, resp);
            case TAG_WRITE -> simulation.handleWriteTag(ctx, resp);
            case TAG_SIMULATE -> simulation.handleToggleTagSimulation(ctx, resp);
            case SIMULATION_SCOPE -> simulation.handleBulkSimulationByScope(ctx, resp);
            case SIMULATION_ALL -> simulation.handleBulkSimulationAll(ctx, resp);
        };
    }

    private void assertForbidden() throws Exception {
        verify(resp).setStatus(HttpServletResponse.SC_FORBIDDEN);
        verifyNoInteractions(deviceManager, registry);
        verify(readLimiter, never()).checkRequest(any(), any());
        verify(writeLimiter, never()).checkRequest(any(), any());
        resp.getWriter().flush();
        JSONObject json = new JSONObject(body.toString());
        assertThat(json.getBoolean("success")).isFalse();
        assertThat(json.getString("error")).contains("Administrator");
    }

    private void assertPassedGate() {
        verify(resp, never()).setStatus(HttpServletResponse.SC_FORBIDDEN);
        verify(resp, never()).setStatus(HttpServletResponse.SC_UNAUTHORIZED);
        verify(resp).setStatus(429);
    }

    @ParameterizedTest
    @EnumSource(MutatingRoute.class)
    @DisplayName("a signed-in user without the Administrator role gets 403 and nothing runs")
    void nonAdminGets403(MutatingRoute route) throws Exception {
        signInWithRoles("Designer", "Operator");

        assertThat(call(route)).isNull();

        assertForbidden();
    }

    @ParameterizedTest
    @EnumSource(MutatingRoute.class)
    @DisplayName("a signed-in user with no roles gets 403")
    void noRolesGets403(MutatingRoute route) throws Exception {
        signInWithRoles();

        call(route);

        assertForbidden();
    }

    @ParameterizedTest
    @EnumSource(MutatingRoute.class)
    @DisplayName("signed in by the module's own check but no Gateway web session gets 403")
    void noGatewaySessionGets403(MutatingRoute route) throws Exception {
        noGatewaySession();

        call(route);

        assertForbidden();
    }

    @ParameterizedTest
    @EnumSource(MutatingRoute.class)
    @DisplayName("an Administrator gets past the gate")
    void adminPasses(MutatingRoute route) throws Exception {
        signInWithRoles("Administrator");

        call(route);

        assertPassedGate();
    }

    @ParameterizedTest
    @EnumSource(MutatingRoute.class)
    @DisplayName("the role match ignores case")
    void roleMatchIgnoresCase(MutatingRoute route) throws Exception {
        signInWithRoles("administrator");

        call(route);

        assertPassedGate();
    }

    @ParameterizedTest
    @EnumSource(MutatingRoute.class)
    @DisplayName("nobody signed in still gets 401, not 403")
    void anonymousGets401(MutatingRoute route) throws Exception {
        when(request.getSession(false)).thenReturn(null);
        when(ctx.getActor()).thenReturn(null);

        call(route);

        verify(resp).setStatus(HttpServletResponse.SC_UNAUTHORIZED);
        verify(resp, never()).setStatus(HttpServletResponse.SC_FORBIDDEN);
        verifyNoInteractions(deviceManager, registry);
    }
}
