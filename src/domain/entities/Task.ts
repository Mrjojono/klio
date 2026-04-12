enum TaskState {
    Pending = "Pending",
    InProgress = "InProgress",
    Completed = "Completed"
}

class Task {
    id: number;
    title: string;
    description: string;
    completed: boolean;
    state: TaskState;

    constructor(id: number, title: string, description: string, completed: boolean = false, state: TaskState = TaskState.Pending    ) {
        this.id = id;
        this.title = title;
        this.description = description;
        this.completed = completed;
        this.state = state;
    }
}

export { Task, TaskState };