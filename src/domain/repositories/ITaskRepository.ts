import { Task } from "../entities/Task";

export interface ITaskRepository {
    createTask(task: Task): Promise<Task>;
    getTaskById(id: number): Promise<Task | null>;
    updateTask(id: number, task: Task): Promise<Task | null>;
    deleteTask(id: number): Promise<void>;
    getAllTasks(): Promise<Task[]>;
}