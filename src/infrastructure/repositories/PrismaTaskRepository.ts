import {PrismaClient} from "@prisma/client";
import type {ITaskRepository} from "../../domain/repositories/ITaskRepository";
import {Task} from "../../domain/entities/Task";
import {TaskMapper} from "../mappers/TaskMapper";

export class PrismaTaskRepository implements ITaskRepository {

    constructor(private prisma: PrismaClient) {
    }

    async createTask(task: Task): Promise<Task> {
        const created = await this.prisma.task.create({
            data: TaskMapper.toPrisma(task)
        });

        return TaskMapper.toDomain(created);
    }
    async deleteTask(id: number): Promise<void> {
        await this.prisma.task.delete({
            where: {id}
        });
    }


    async getTaskById(id: number): Promise<Task | null> {
        const task = await this.prisma.task.findUnique({
            where: {id}
        });
        return task ? TaskMapper.toDomain(task) : null;
    }

    async getAllTasks(): Promise<Task[]> {
        const tasks = await this.prisma.task.findMany();
        return tasks.map(TaskMapper.toDomain);
    }

    async updateTask(id: number, task: Task): Promise<Task | null> {
        try {
            const updated = await this.prisma.task.update({
                where: {id},
                data: TaskMapper.toPrisma(task)
            });

            return TaskMapper.toDomain(updated);
        } catch (error) {
            throw error;
        }
    }


}