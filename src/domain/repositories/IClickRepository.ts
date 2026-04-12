import { ClickEvent } from "../entities/ClickEvent";

export interface IClickRepository {
    create(click: ClickEvent): Promise<ClickEvent>;


    countByLinkId(linkId: string): Promise<number>;
    
    findByLinkId(linkId: string): Promise<ClickEvent[]>;
}