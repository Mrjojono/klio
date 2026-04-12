import type { FastifyInstance } from "fastify"
import { CreateTaskSchema } from "../schemas/task.schema"
import { CreateTaskUseCase } from "../../../application/use-cases/Task/CreateTask.ts"
import { PrismaTaskRepository } from "../../../infrastructure/repositories/PrismaTaskRepository"



export async function taskRoutes(app: FastifyInstance) {

    const taskRepository = new PrismaTaskRepository(app.prisma)
    const createTaskUseCase = new CreateTaskUseCase(taskRepository)

    app.post("/tasks", async (req, reply) => {
        const data = CreateTaskSchema.parse(req.body)
        const task = await createTaskUseCase.execute(
            data.title,
            data.description,
            data.state
        )
        return reply.status(201).send(task)
    })

    app.get("/tasks/:id", async (req, reply) => {
        const { id } = req.params as { id: string }
        const task = await taskRepository.getTaskById(Number(id))

        if (!task) {
            return reply.status(404).send({ message: "Task not found" })
        }

        return task
    })

    app.get("/tasks", async (req, reply) => {
        const tasks = await taskRepository.getAllTasks()
        return tasks
    })

    app.delete("/tasks/:id", async (req, reply) => {
        const { id } = req.params as { id: string }
        await taskRepository.deleteTask(Number(id))
        return reply.status(204).send()
    })

    app.put("/tasks/:id", async (req, reply) => {
        const { id } = req.params as { id: string }
        const data = CreateTaskSchema.parse(req.body)
        // ton updateTask use case ici
    })
}