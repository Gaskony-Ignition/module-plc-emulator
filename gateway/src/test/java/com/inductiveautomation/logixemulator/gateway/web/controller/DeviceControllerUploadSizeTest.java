package com.inductiveautomation.logixemulator.gateway.web.controller;

import com.google.common.collect.ImmutableList;
import com.inductiveautomation.ignition.common.auth.web.WebAuthUser;
import com.inductiveautomation.ignition.common.auth.web.WebAuthUserContext;
import com.inductiveautomation.ignition.gateway.dataroutes.RequestContext;
import com.inductiveautomation.ignition.gateway.web.session.WebUiSession;
import com.inductiveautomation.logixemulator.gateway.DeviceRegistry;
import com.inductiveautomation.logixemulator.gateway.device.LogixEmulatorConfig;
import com.inductiveautomation.logixemulator.gateway.device.LogixEmulatorDevice;
import com.inductiveautomation.logixemulator.gateway.web.DeviceFileManager;
import com.inductiveautomation.logixemulator.gateway.web.RateLimiter;
import jakarta.servlet.ReadListener;
import jakarta.servlet.ServletInputStream;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.servlet.http.HttpSession;
import org.json.JSONObject;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.MockedStatic;
import org.mockito.junit.jupiter.MockitoExtension;

import java.io.ByteArrayInputStream;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * KNOWN_ISSUES #11: the upload honours the target device's "Max File Size (MB)" setting
 * (default 50 MB when no device is named). Real DeviceController.handleFileUpload; the Gateway
 * session, servlet request/response and device lookup around it are faked.
 */
@ExtendWith(MockitoExtension.class)
class DeviceControllerUploadSizeTest {

    private static final long MB = 1024L * 1024L;

    @Mock DeviceFileManager deviceManager;
    @Mock DeviceRegistry registry;
    @Mock RateLimiter rateLimiter;
    @Mock RateLimiter writeLimiter;
    @Mock RateLimiter.RateLimitResult allowed;
    @Mock RequestContext ctx;
    @Mock HttpServletRequest request;
    @Mock HttpServletResponse resp;
    @Mock HttpSession session;
    @Mock LogixEmulatorDevice device;
    @Mock LogixEmulatorConfig config;

    MockedStatic<WebUiSession> webUiSession;
    DeviceController controller;

    @BeforeEach
    void setUp() {
        controller = new DeviceController(deviceManager, registry, rateLimiter, writeLimiter);
        lenient().when(ctx.getRequest()).thenReturn(request);
        lenient().when(request.getSession(false)).thenReturn(session);
        lenient().when(session.getAttribute("user")).thenReturn("admin");
        lenient().when(request.getHeader("X-Requested-With")).thenReturn("XMLHttpRequest");
        lenient().when(allowed.isAllowed()).thenReturn(true);
        lenient().when(rateLimiter.checkRequest(any(), any())).thenReturn(allowed);

        WebAuthUser user = WebAuthUser.builder().id("1").userName("admin")
            .roles(ImmutableList.of("Administrator")).build();
        WebAuthUserContext userContext = mock(WebAuthUserContext.class);
        when(userContext.getWebAuthUser()).thenReturn(Optional.of(user));
        WebUiSession webSession = mock(WebUiSession.class);
        when(webSession.getUserContext()).thenReturn(userContext);
        webUiSession = mockStatic(WebUiSession.class);
        webUiSession.when(() -> WebUiSession.find(ctx)).thenReturn((Optional) Optional.of(webSession));
    }

    @AfterEach
    void tearDown() {
        webUiSession.close();
    }

    private void deviceWithMaxMB(int maxFileSizeMB) {
        when(request.getQueryString()).thenReturn("device=PLC1");
        when(deviceManager.findDeviceByName("PLC1")).thenReturn(Optional.of(device));
        when(device.getConfiguration()).thenReturn(config);
        when(config.parser()).thenReturn(new LogixEmulatorConfig.ParserSettings(
            null, null, LogixEmulatorConfig.ParserType.ROCKWELL, true, 5, maxFileSizeMB));
    }

    private static ServletInputStream emptyBody() {
        ByteArrayInputStream in = new ByteArrayInputStream(new byte[0]);
        return new ServletInputStream() {
            @Override public int read() {
                return in.read();
            }
            @Override public boolean isFinished() {
                return in.available() == 0;
            }
            @Override public boolean isReady() {
                return true;
            }
            @Override public void setReadListener(ReadListener listener) { }
        };
    }

    @Test
    @DisplayName("a device limit below the default rejects an upload the default would accept")
    void deviceLimitLowerThanDefaultRejects() throws Exception {
        deviceWithMaxMB(1);
        when(request.getContentLengthLong()).thenReturn(2 * MB);

        JSONObject result = controller.handleFileUpload(ctx, resp);

        verify(resp).setStatus(HttpServletResponse.SC_REQUEST_ENTITY_TOO_LARGE);
        assertThat(result.getString("error")).contains("exceeds max 1 MB");
    }

    @Test
    @DisplayName("a device limit above the default accepts an upload the default would reject")
    void deviceLimitHigherThanDefaultAccepts() throws Exception {
        deviceWithMaxMB(100);
        when(request.getContentLengthLong()).thenReturn(60 * MB);
        when(request.getInputStream()).thenReturn(emptyBody());

        JSONObject result = controller.handleFileUpload(ctx, resp);

        verify(resp, never()).setStatus(HttpServletResponse.SC_REQUEST_ENTITY_TOO_LARGE);
        // Past the size gate the empty body is what stops it.
        verify(resp).setStatus(HttpServletResponse.SC_BAD_REQUEST);
        assertThat(result.getString("error")).isEqualTo("No file content provided");
    }

    @Test
    @DisplayName("the streamed body is capped at the device limit when no Content-Length is sent")
    void streamedBodyCappedAtDeviceLimit() throws Exception {
        deviceWithMaxMB(1);
        when(request.getContentLengthLong()).thenReturn(-1L);
        byte[] twoMB = new byte[(int) (2 * MB)];
        java.util.Arrays.fill(twoMB, (byte) 'a');
        ByteArrayInputStream in = new ByteArrayInputStream(twoMB);
        when(request.getInputStream()).thenReturn(new ServletInputStream() {
            @Override public int read() {
                return in.read();
            }
            @Override public int read(byte[] b, int off, int len) {
                return in.read(b, off, len);
            }
            @Override public boolean isFinished() {
                return in.available() == 0;
            }
            @Override public boolean isReady() {
                return true;
            }
            @Override public void setReadListener(ReadListener listener) { }
        });

        controller.handleFileUpload(ctx, resp);

        // readRequestContent throws once the 1 MB cap is passed; the handler reports it as a 500.
        verify(resp).setStatus(HttpServletResponse.SC_INTERNAL_SERVER_ERROR);
        verify(deviceManager, never()).saveFileToDevice(any(), any(), any());
    }

    @Test
    @DisplayName("with no device named the default 50 MB still applies")
    void noDeviceUsesDefault() throws Exception {
        when(request.getQueryString()).thenReturn(null);
        when(request.getContentLengthLong()).thenReturn(51 * MB);

        JSONObject result = controller.handleFileUpload(ctx, resp);

        verify(resp).setStatus(HttpServletResponse.SC_REQUEST_ENTITY_TOO_LARGE);
        assertThat(result.getString("error")).contains("exceeds max 50 MB");
    }

    @Test
    @DisplayName("an out-of-range device setting is clamped to 1-500 MB")
    void deviceSettingClamped() throws Exception {
        deviceWithMaxMB(9999);
        when(request.getContentLengthLong()).thenReturn(501 * MB);

        JSONObject result = controller.handleFileUpload(ctx, resp);

        verify(resp).setStatus(HttpServletResponse.SC_REQUEST_ENTITY_TOO_LARGE);
        assertThat(result.getString("error")).contains("exceeds max 500 MB");
    }
}
