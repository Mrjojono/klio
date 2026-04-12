import { Link,LinkState } from "../entities/Link";

export interface ILinkRepository {

    createLink(link: Link): Promise<Link>;
    findById(id: string): Promise<Link | null>;
    findByCode(code: string): Promise<Link | null>;
    updateLink(id:string,link: Link): Promise<Link>;
    deleteLink(id: string): Promise<void>;
    findAll(): Promise<Link[]>;
    updateStatus(id: string, status: LinkState): Promise<void>;
}