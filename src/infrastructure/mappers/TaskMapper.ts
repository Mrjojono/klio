import { Task, TaskState } from "../../domain/entities/Task";

export class TaskMapper {

  static toDomain(prismaTask: any): Task {
    return new Task(
      prismaTask.id,
      prismaTask.title,
      prismaTask.description || "",
      prismaTask.completed,
      prismaTask.state as TaskState
    );
  }

  static toPrisma(task: Task) {
    return {
      title: task.title,
      description: task.description,
      completed: task.completed,
      state: task.state
    };
  }
}