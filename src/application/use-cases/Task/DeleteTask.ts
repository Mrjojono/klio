import type { ITaskRepository } from "../../../domain/repositories/ITaskRepository.ts";

export class DeleteTaskUseCase {
    constructor(private taskRepository: ITaskRepository) { }
    
    async execute(id: number): Promise<void> {

        const existingTask = await this.taskRepository.getTaskById(id);
        if (!existingTask) {
            throw new Error(`Task with id ${id} not found`);
        }

        await this.taskRepository.deleteTask(id);
    }
}