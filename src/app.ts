import Fastify from "fastify";
import { prismaPlugin } from "./infrastructure/plugins/prisma.plugin";
import { redisPlugin } from "./infrastructure/plugins/redis.plugin";
import { taskRoutes } from "./interface/http/routes/task.routes";
import { linkRoutes } from "./interface/http/routes/links.routes";
import { webhookRoutes } from "./interface/http/routes/webhook.routes";
// plus tard: import { redirectRoutes } from "./interface/http/routes/redirect.routes";

export async function buildServer() {
    const app = Fastify({ logger: true });


    await app.register(prismaPlugin);
    await app.register(redisPlugin);


    app.get("/", async (request, reply) => {
        return { hello: "world" };
    });

    await app.register(taskRoutes);
    await app.register(linkRoutes);
    await app.register(webhookRoutes);
    // await app.register(redirectRoutes);

    return app;
}


const app = await buildServer();

app.listen(
    { port: Number(process.env.PORT) || 3000, host: "::" },
    (err, address) => {
        if (err) {
            app.log.error(err);
            process.exit(1);
        }
        app.log.info(`Server is now listening on ${address}`);
    },
);
