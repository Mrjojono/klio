import { PrismaClient } from "@prisma/client";
import Fastify from "fastify";

export const prisma = new PrismaClient();

export function buildServer() {
  const fastify = Fastify({ logger: true });

  fastify.decorate("prisma", prisma);

  fastify.addHook("onClose", async () => {
    await prisma.$disconnect();
  });

  return fastify;
}