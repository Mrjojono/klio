import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { WORKSPACE_ROLES } from "../../../domain/entities/Account";
import type { Container } from "../../../container";
import { presentApiKey, presentInvitation, presentMember, presentWorkspace } from "../presenters";
import {
    ApiKeyListResponse,
    ApiKeyResponse,
    InvitationListResponse,
    InvitationResponse,
    MemberListResponse,
    WorkspacePageResponse,
    SecurityPolicyResponse,
    DetectionRulesResponse,
    WorkspaceResponse,
} from "../responses";
import { IdParams, PageQuery, SecurityModeSchema } from "../schemas";
import { PlatformDetectionSchema, WorkspaceDetectionSchema } from "../../../application/security/detectionSchemas";

const Role = z.enum(WORKSPACE_ROLES);
const Name = z.string().trim().min(1).max(100);
const UserParams = z.object({ userId: z.uuid() });

/** Chaque invitation peut envoyer un e-mail à une adresse libre : borner l'usage comme relais de spam. */
const inviteLimit = { rateLimit: { max: 30, timeWindow: "1 hour", skipOnError: false } };

/** Workspaces, membres, invitations, clés d'API (ADR-005). */
export function workspaceRoutes(c: Container): FastifyPluginAsyncZod {
    const admin = c.useCases.workspaces;
    const tags = ["workspaces"];

    return async (app) => {
        app.get(
            "/workspaces",
            { schema: { tags, summary: "Workspaces you can open (all of them for a platform admin)", querystring: PageQuery, response: { 200: WorkspacePageResponse } }, config: { noWorkspace: true } },
            async (req) => {
                const page = await admin.list(req.identity, req.query);
                return { items: page.items.map(presentWorkspace), nextCursor: page.nextCursor };
            },
        );

        app.post(
            "/workspaces",
            { schema: { tags, summary: "Create a workspace (you become its owner)", body: z.object({ name: Name }), response: { 201: WorkspaceResponse } }, config: { noWorkspace: true } },
            async (req, reply) => {
                const ws = await admin.create(req.identity, req.body.name);
                return reply.code(201).send(presentWorkspace({ ...ws, role: "OWNER" }));
            },
        );

        app.get("/workspace", { schema: { tags, summary: "Current workspace (header x-klio-workspace)", response: { 200: WorkspaceResponse } } }, async (req) =>
            presentWorkspace(await admin.current(req.principal)),
        );

        app.patch(
            "/workspace",
            { schema: { tags, summary: "Rename the workspace", body: z.object({ name: Name }), response: { 200: WorkspaceResponse } }, config: { role: "ADMIN" } },
            async (req) => presentWorkspace({ ...(await admin.rename(req.principal, req.body.name)), role: req.principal.role }),
        );

        app.delete(
            "/workspace",
            { schema: { tags, summary: "Delete the workspace and all its data", body: z.object({ confirmSlug: z.string() }) }, config: { role: "OWNER" } },
            async (req, reply) => {
                await admin.delete(req.principal, req.body.confirmSlug);
                return reply.code(204).send();
            },
        );

        // --- Politique de sécurité (ADR-007) -------------------------------------------

        app.get(
            "/workspace/security-policy",
            { schema: { tags, summary: "Destination protection of this workspace", response: { 200: SecurityPolicyResponse } } },
            async (req) => c.policies.forWorkspace(req.principal.workspaceId),
        );

        app.put(
            "/workspace/security-policy",
            {
                schema: {
                    tags,
                    summary: "Set the destination protection: OFF, MONITOR, PROTECT or STRICT, with domain lists",
                    body: z.object({
                        mode: SecurityModeSchema,
                        protectedDomains: z.array(z.string().max(253)).max(500).default([]),
                        allowlist: z.array(z.string().max(253)).max(500).default([]),
                        blocklist: z.array(z.string().max(253)).max(500).default([]),
                    }),
                    response: { 200: SecurityPolicyResponse },
                },
                config: { role: "ADMIN" },
            },
            async (req) => c.policies.update(req.principal, req.body),
        );

        // --- Règles de détection (ADR-010) -----------------------------------------------

        app.get(
            "/workspace/detection-rules",
            {
                schema: {
                    tags,
                    summary: "Detection rules in force: common rules, plus this workspace's own brands, words and weights",
                    response: { 200: DetectionRulesResponse },
                },
            },
            async (req) => c.detection.view(req.principal),
        );

        app.put(
            "/workspace/detection-rules",
            {
                schema: {
                    tags,
                    summary: "Set this workspace's own brands, phishing words, risky extensions and weights (added to the common rules)",
                    body: WorkspaceDetectionSchema,
                    response: { 200: DetectionRulesResponse },
                },
                config: { role: "ADMIN" },
            },
            async (req) => c.detection.updateWorkspace(req.principal, req.body),
        );

        app.put(
            "/platform/detection-rules",
            {
                schema: {
                    tags,
                    summary: "Replace the common detection rules (platform administrators)",
                    body: PlatformDetectionSchema,
                    response: { 200: DetectionRulesResponse },
                },
                config: { platform: true },
            },
            async (req) => c.detection.updatePlatform(req.principal, req.body),
        );

        // --- Membres ------------------------------------------------------------------

        app.get("/workspace/members", { schema: { tags, response: { 200: MemberListResponse } } }, async (req) => ({
            items: (await admin.members(req.principal)).map(presentMember),
        }));

        app.patch(
            "/workspace/members/:userId",
            { schema: { tags, summary: "Change a member's role", params: UserParams, body: z.object({ role: Role }) }, config: { role: "ADMIN" } },
            async (req, reply) => {
                await admin.changeRole(req.principal, req.params.userId, req.body.role);
                return reply.code(204).send();
            },
        );

        app.delete(
            "/workspace/members/:userId",
            // VIEWER : chacun peut quitter un workspace ; retirer quelqu'un d'autre exige ADMIN (cas d'usage).
            { schema: { tags, summary: "Remove a member, or leave the workspace", params: UserParams }, config: { role: "VIEWER" } },
            async (req, reply) => {
                await admin.removeMember(req.principal, req.params.userId);
                return reply.code(204).send();
            },
        );

        // --- Invitations --------------------------------------------------------------

        app.get("/workspace/invitations", { schema: { tags, summary: "Pending invitations", response: { 200: InvitationListResponse } }, config: { role: "ADMIN" } }, async (req) => ({
            items: (await admin.invitations(req.principal)).map((i) => presentInvitation(i)),
        }));

        app.post(
            "/workspace/invitations",
            {
                schema: {
                    tags,
                    summary: "Invite someone by e-mail when sending is configured (the token is returned once, valid 7 days)",
                    body: z.object({ email: z.email().max(254), role: Role.default("MEMBER") }),
                    response: { 201: InvitationResponse },
                },
                config: { role: "ADMIN", ...inviteLimit },
            },
            async (req, reply) => {
                const sent = await admin.invite(req.principal, req.body.email, req.body.role);
                return reply.code(201).send(presentInvitation(sent.invitation, sent));
            },
        );

        app.post(
            "/workspace/invitations/:id/resend",
            {
                schema: { tags, summary: "Send an invitation again with a new link (the previous one stops working)", params: IdParams, response: { 200: InvitationResponse } },
                config: { role: "ADMIN", ...inviteLimit },
            },
            async (req) => {
                const sent = await admin.resendInvitation(req.principal, req.params.id);
                return presentInvitation(sent.invitation, sent);
            },
        );

        app.delete("/workspace/invitations/:id", { schema: { tags, params: IdParams }, config: { role: "ADMIN" } }, async (req, reply) => {
            await admin.revokeInvitation(req.principal, req.params.id);
            return reply.code(204).send();
        });

        // --- Clés d'API ---------------------------------------------------------------

        app.get("/workspace/api-keys", { schema: { tags, response: { 200: ApiKeyListResponse } }, config: { role: "ADMIN" } }, async (req) => ({
            items: (await admin.apiKeys(req.principal)).map((k) => presentApiKey(k)),
        }));

        app.post(
            "/workspace/api-keys",
            {
                schema: {
                    tags,
                    summary: "Create an API key (shown once; use it as a Bearer token)",
                    body: z.object({
                        name: Name,
                        role: Role.default("MEMBER"),
                        expiresAt: z.iso.datetime().transform((s) => new Date(s)).nullish(),
                    }),
                    response: { 201: ApiKeyResponse },
                },
                config: { role: "ADMIN" },
            },
            async (req, reply) => {
                const { apiKey, key } = await admin.createApiKey(req.principal, req.body);
                return reply.code(201).send(presentApiKey(apiKey, key));
            },
        );

        app.delete("/workspace/api-keys/:id", { schema: { tags, summary: "Revoke an API key", params: IdParams }, config: { role: "ADMIN" } }, async (req, reply) => {
            await admin.revokeApiKey(req.principal, req.params.id);
            return reply.code(204).send();
        });
    };
}
