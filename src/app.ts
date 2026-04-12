import Fastify from 'fastify'
import { taskRoutes } from './interface/http/routes/task.routes'
import {linkRoutes} from "./interface/http/routes/links.routes.ts";
import { buildServer } from './infrastructure/plugins/prisma.plugin.ts'

const fastify = buildServer()

fastify.get('/', function (request, reply) {
    reply.send({ hello: 'world' })
})

fastify.register(taskRoutes)
fastify.register(linkRoutes)

fastify.listen(
    { port: Number(process.env.PORT) || 3000, host:"::" },
    function (err, address) {
        if (err) {
            fastify.log.error(err)
            process.exit(1)
        }
        fastify.log.info(`Server is now listening on ${address}`)
    }
)