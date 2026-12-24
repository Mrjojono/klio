import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Container } from "../../../container";
import { ReportScheduleListResponse, ReportScheduleResponse } from "../responses";
import { IdParams, ReportScheduleBody } from "../schemas";

/** Rapports envoyés par e-mail (ADR-018). La page de rapport elle-même utilise les statistiques. */
export function reportRoutes(c: Container): FastifyPluginAsyncZod {
    const reports = c.reportSchedules;
    const tags = ["reports"];

    return async (app) => {
        app.get(
            "/report-schedules",
            { schema: { tags, summary: "Scheduled e-mail reports of this workspace", response: { 200: ReportScheduleListResponse } } },
            async (req) => reports.list(req.principal),
        );

        app.post(
            "/report-schedules",
            {
                schema: { tags, summary: "Send a weekly or monthly report to members", body: ReportScheduleBody, response: { 201: ReportScheduleResponse } },
                config: { role: "ADMIN" },
            },
            async (req, reply) => reply.code(201).send(await reports.create(req.principal, req.body)),
        );

        app.delete(
            "/report-schedules/:id",
            { schema: { tags, summary: "Stop a scheduled report", params: IdParams }, config: { role: "ADMIN" } },
            async (req, reply) => {
                await reports.delete(req.principal, req.params.id);
                return reply.code(204).send();
            },
        );
    };
}
