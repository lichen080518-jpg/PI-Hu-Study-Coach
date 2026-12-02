package cn.huxueban.coach;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.net.URI;
import org.junit.Test;

public class ServerOriginTest {
    @Test
    public void acceptsLanHttpsAndNormalizesOnlyOriginSyntax() {
        assertEquals("https://192.168.1.8:3443", ServerOrigin.parse(" https://192.168.1.8:3443/ "));
        assertEquals("https://study.example", ServerOrigin.parse("HTTPS://STUDY.EXAMPLE:443"));
        assertEquals("https://study.example", ServerOrigin.parse("https://study.example."));
        assertEquals("https://[2001:db8::8]:3443", ServerOrigin.parse("https://[2001:db8::8]:3443"));
    }

    @Test
    public void rejectsCredentialsPathsAndNonHttpsAddresses() {
        for (String input : new String[] {
            "http://192.168.1.8:3000", "https://study.example/review", "https://study.example?next=evil",
            "https://study.example#fragment", "https://user:pass@study.example", "https://study.example:0",
            "https://study.example:65536", "https://", "study.example", "https://192.168.1.008",
            "https://2130706433", "https://127.1", "https://0x7f000001", "https://0x7f.0.0.1"
        }) {
            assertThrows(input, IllegalArgumentException.class, () -> ServerOrigin.parse(input));
        }
    }

    @Test
    public void rejectsPhoneLoopbackAndLocalShellAddresses() {
        for (String input : new String[] {
            "https://localhost", "https://LOCALHOST:3443", "https://localhost.", "https://a.localhost",
            "https://127.0.0.1", "https://127.10.20.30:3443", "https://0.0.0.0", "https://[::]",
            "https://[::1]", "https://[0:0:0:0:0:0:0:1]", "https://[::ffff:127.0.0.1]"
        }) {
            assertThrows(input, IllegalArgumentException.class, () -> ServerOrigin.parse(input));
        }
    }

    @Test
    public void grantsOnlyTheConfiguredSchemeHostAndEffectivePort() {
        String origin = "https://study.example:3443";
        assertTrue(ServerOrigin.matches(origin, URI.create("https://study.example:3443/review?tab=mistakes")));
        assertTrue(ServerOrigin.matches("https://study.example", URI.create("https://study.example:443/")));
        assertTrue(ServerOrigin.matches("https://[2001:db8::8]:3443", URI.create("https://[2001:db8:0:0:0:0:0:8]:3443/")));
        for (String input : new String[] {
            "https://study.example/", "https://study.example:3444/", "http://study.example:3443/",
            "https://study.example.evil:3443/", "https://study.example:3443@evil.example/",
            "https://user@study.example:3443/", "https://study.example.:3443/",
            "https://localhost/", "data:text/html,hello", "//study.example:3443/path"
        }) {
            assertFalse(input, ServerOrigin.matches(origin, URI.create(input)));
        }
    }
}
