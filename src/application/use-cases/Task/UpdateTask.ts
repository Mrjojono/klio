// application/use-cases/Task/UpdateTask.ts
import { Task, TaskState } from "../../../domain/entities/Task.ts";
import type { ITaskRepository } from "../../../domain/repositories/ITaskRepository.ts";

type UpdateTaskInput = {
    title?: string;
    description?: string;
    state?: string;
};

export class UpdateTaskUseCase {
    constructor(private taskRepository: ITaskRepository) {}

    async execute(id: number, data: UpdateTaskInput): Promise<Task | null> {
        const existingTask = await this.taskRepository.getTaskById(id);
        if (!existingTask) {
            throw new Error(`Task with id ${id} not found`);
        }

        // On garde l’ancien titre/description si non fournis
        const newTitle = data.title ?? existingTask.title;
        const newDescription = data.description ?? existingTask.description;
        const newState: TaskState = (data.state as TaskState) ?? existingTask.state;

        const updatedTask = new Task(
            id,
            newTitle,
            newDescription,
            existingTask.completed,
            newState
        );

        return await this.taskRepository.updateTask(id, updatedTask);
    }
}