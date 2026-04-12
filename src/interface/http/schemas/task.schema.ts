import {z} from "zod";

export const CreateTaskSchema = z.object({
    title: z.string().min(1, "Title is required").max(100),
    description: z.string().max(500),
    state: z.enum(["Pending", "InProgress", "Completed"]).optional(),
});

export const UpdateTaskSchema = z.object({
    title: z.string().min(1, "Title is required").max(100).optional(),
    description: z.string().max(500).optional(),
    state: z.enum(["Pending", "Completed"]).optional(),
})