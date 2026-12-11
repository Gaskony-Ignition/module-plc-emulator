package com.inductiveautomation.logixemulator.gateway.web.controller;

import com.google.common.collect.ImmutableList;
import com.inductiveautomation.ignition.common.auth.web.WebAuthUser;
import com.inductiveautomation.ignition.common.auth.web.WebAuthUserContext;
import com.inductiveautomation.ignition.gateway.dataroutes.RequestContext;
import com.inductiveautomation.ignition.gateway.web.session.WebUiSession;
import org.mockito.MockedStatic;
import org.mockito.quality.Strictness;

import java.util.Optional;

import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockStatic;
import static org.mockito.Mockito.withSettings;

/**
 * Makes the Gateway web-session lookup answer "signed in as an Administrator" for one request
 * context, so controller tests that are about something other than the role gate get past it.
 * Close it after the test (the static mock is per thread).
 */
final class AdminSession implements AutoCloseable {

    private final MockedStatic<WebUiSession> lookup;

    @SuppressWarnings({"unchecked", "rawtypes"})
    AdminSession(RequestContext ctx) {
        WebAuthUser user = WebAuthUser.builder().id("1").userName("admin")
            .roles(ImmutableList.of("Administrator")).build();
        WebAuthUserContext userContext = mock(WebAuthUserContext.class, withSettings().strictness(Strictness.LENIENT));
        lenient().when(userContext.getWebAuthUser()).thenReturn(Optional.of(user));
        WebUiSession session = mock(WebUiSession.class, withSettings().strictness(Strictness.LENIENT));
        lenient().when(session.getUserContext()).thenReturn(userContext);
        lookup = mockStatic(WebUiSession.class, withSettings().strictness(Strictness.LENIENT));
        lookup.when(() -> WebUiSession.find(ctx)).thenReturn((Optional) Optional.of(session));
    }

    @Override
    public void close() {
        lookup.close();
    }
}
