import { Task,TaskState } from "../../../domain/entities/Task.ts";
import type { ITaskRepository } from "../../../domain/repositories/ITaskRepository.ts";

export class CreateTaskUseCase {
    constructor(private taskRepository: ITaskRepository) {}

    async execute(title: string, description: string, state?: string): Promise<Task> {
        const taskState = (state as TaskState) || TaskState.Pending;
        const task = new Task(0, title, description, false, taskState);

        return await this.taskRepository.createTask(task);
    }

}