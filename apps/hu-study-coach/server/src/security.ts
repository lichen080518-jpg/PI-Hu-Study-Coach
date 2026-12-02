import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { roleSchema, type Role } from "./contracts.ts";
import { HttpError, parse } from "./http.ts";
import type { ModelSettingsController } from "./model-settings.ts";
import type { Store } from "./store.ts";

const cookieName = "hu-study-session";
const sessionSeconds = 12 * 60 * 60;
const loginSchema = z.object({ role: roleSchema, passcode: z.string().min(1).max(200) });
const launcherOrigins = new Set(["https://localhost", "capacitor://localhost"]);

export function registerSecurity(app: FastifyInstance, store: Store, models: ModelSettingsController, options: {
	passcodes: Record<Role, string>;
	publicOrigin: URL | null;
	secure: boolean;
}) {
	const credentials = { reviewer: digest(options.passcodes.reviewer), student: digest(options.passcodes.student) };
	const rateLimit = new Map<string, { count: number; until: number }>();
	const secure = options.secure ? "; Secure" : "";
	const cookieAttributes = `Path=/; HttpOnly; SameSite=Strict${secure}`;
	const sessionResponse = async (role: Role | null) => {
		const { provider, tutor } = models.current();
		const enabled = provider === "local" || role !== null && await models.codexAuth() === "ready";
		return { role, modelProvider: provider, modelAvailable: tutor.available && enabled, visionAvailable: tutor.visionAvailable && enabled };
	};

	function roleFor(request: FastifyRequest): Role | null {
		const token = sessionToken(request);
		return token ? store.getSession(digest(token).toString("hex")) : null;
	}

	app.addHook("onRequest", async (request, reply) => {
		// Only the native shell needs to exclude same-origin frames that could inherit its bridge.
		const frameSource = /(?:^|\s)HuStudyShell\/1(?:\s|$)/.test(request.headers["user-agent"] ?? "") ? "'none'" : "'self'";
		reply.header("Cache-Control", "no-store").header("X-Content-Type-Options", "nosniff")
			.header("X-Frame-Options", "DENY").header("Referrer-Policy", "no-referrer")
			.header("Content-Security-Policy", `default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; frame-src ${frameSource}; form-action 'self'; img-src 'self' data: blob:`);
		const host = request.headers.host ?? "";
		const expectedHost = options.publicOrigin?.host;
		if (expectedHost ? host !== expectedHost : !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host)) {
			throw new HttpError(421, "请使用配置的服务地址访问。");
		}
		const origin = request.headers.origin;
		const allowedOrigin = options.publicOrigin?.origin ?? `${request.protocol}://${host}`;
		const api = request.url.startsWith("/api/");
		const launcherOrigin = launcherOrigins.has(origin ?? "");
		const mobileHeader = request.headers["x-hu-study-client"];
		const anonymous = request.headers.authorization === undefined && request.headers.cookie === undefined;
		if (api && request.method === "OPTIONS") {
			const method = request.headers["access-control-request-method"];
			const headers = request.headers["access-control-request-headers"];
			// The bundled connection page can probe a server, but cannot log in or use its data.
			if (!options.publicOrigin || !launcherOrigin || !anonymous || request.url !== "/api/session"
				|| method !== "GET" || typeof headers !== "string" || headers.trim().toLowerCase() !== "x-hu-study-client") {
				throw new HttpError(403, "App 请求来源不匹配。");
			}
			reply.header("Access-Control-Allow-Origin", origin).header("Vary", "Origin")
				.header("Access-Control-Allow-Methods", "GET")
				.header("Access-Control-Allow-Headers", "x-hu-study-client")
				.header("Access-Control-Max-Age", "600");
			return reply.code(204).send();
		}
		if (launcherOrigin) {
			if (!options.publicOrigin || !anonymous || request.url !== "/api/session" || request.method !== "GET" || mobileHeader !== "mobile") {
				throw new HttpError(403, "App 请求来源不匹配。");
			}
			reply.header("Access-Control-Allow-Origin", origin).header("Vary", "Origin");
		} else if (mobileHeader !== undefined || request.headers.authorization !== undefined) {
			// Same-origin GET/HEAD fetches omit Origin; Fetch Metadata supplies the browser-owned boundary instead.
			const sameOriginRead = origin === undefined && ["GET", "HEAD"].includes(request.method)
				&& request.headers["sec-fetch-site"] === "same-origin" && request.headers["sec-fetch-mode"] === "same-origin";
			if (!api || !options.publicOrigin || mobileHeader !== "mobile" || origin !== allowedOrigin && !sameOriginRead) {
				throw new HttpError(403, "App 请求来源不匹配。");
			}
		} else if (origin && origin !== allowedOrigin && (api || !["GET", "HEAD", "OPTIONS"].includes(request.method))) {
			throw new HttpError(403, "请求来源不匹配。");
		}
	});

	app.options("/api/*", async (_request, reply) => reply.code(204).send());
	app.get("/api/session", async (request) => sessionResponse(roleFor(request)));
	app.post("/api/login", async (request, reply) => {
		const { role, passcode } = parse(loginSchema, request.body);
		const now = Date.now();
		for (const [address, limit] of rateLimit) {
			if (limit.until <= now) rateLimit.delete(address);
		}
		const roleAddress = `${request.ip}:${role}`;
		const previous = rateLimit.get(roleAddress);
		if (previous && previous.count >= 10) throw new HttpError(429, "尝试次数过多，请稍后重试。");
		if (!timingSafeEqual(credentials[role], digest(passcode))) {
			if (previous) previous.count++;
			else if (rateLimit.size < 1_000) rateLimit.set(roleAddress, { count: 1, until: now + 5 * 60_000 });
			throw new HttpError(401, "口令有误。");
		}
		const old = sessionToken(request);
		if (old) store.removeSession(digest(old).toString("hex"));
		rateLimit.delete(roleAddress);
		const token = randomBytes(32).toString("base64url");
		store.addSession(digest(token).toString("hex"), role, new Date(now + sessionSeconds * 1_000).toISOString());
		if (request.headers["x-hu-study-client"] === "mobile") return { ...await sessionResponse(role), sessionToken: token };
		reply.header("Set-Cookie", `${cookieName}=${token}; ${cookieAttributes}; Max-Age=${sessionSeconds}`);
		return sessionResponse(role);
	});
	app.post("/api/logout", async (request, reply) => {
		const token = sessionToken(request);
		if (token) store.removeSession(digest(token).toString("hex"));
		if (request.headers["x-hu-study-client"] === "mobile") return reply.code(204).send();
		return reply.header("Set-Cookie", `${cookieName}=; ${cookieAttributes}; Max-Age=0`).code(204).send();
	});

	return {
		roleFor,
		requireRole(request: FastifyRequest, required?: Role): Role {
			const role = roleFor(request);
			if (!role) throw new HttpError(401, "请先登录。");
			if (required && role !== required) throw new HttpError(403, "需要复核人权限。");
			return role;
		},
	};
}

export type Security = ReturnType<typeof registerSecurity>;

function sessionToken(request: FastifyRequest): string | undefined {
	if (request.headers["x-hu-study-client"] === "mobile") {
		return request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
	}
	if (request.headers.authorization !== undefined) return undefined;
	return request.headers.cookie?.match(/(?:^|;\s*)hu-study-session=([A-Za-z0-9_-]{43})(?=;|$)/)?.[1];
}

function digest(value: string): Buffer {
	return createHash("sha256").update(value).digest();
}
