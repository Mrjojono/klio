import {PrismaClient} from "@prisma/client";

import type {ILinkRepository} from "../../domain/repositories/ILinkRepository";
import {Link,LinkState} from "../../domain/entities/Link";
import {LinkMapper} from "../mappers/LinkMapper";

export  class  PrismaLinkRepository implements ILinkRepository {
    constructor( private prisma: PrismaClient) {
    }

    async createLink(link: Link): Promise<Link> {
        const created = await this.prisma.link.create({
            data: LinkMapper.toPrisma(link)
        });

        return LinkMapper.toDomain(created);
    }

    async deleteLink(id: string): Promise<void> {
        await this.prisma.link.delete({
            where: {id}
        });
    }

    async findById(id: string): Promise<Link |null> {
      const FindLink =   await this.prisma.link.findUnique({
            where: {id}
        });
      return FindLink ? LinkMapper.toDomain(FindLink) : null;
    }

    async findByCode(code: string): Promise<Link | null> {
        const FindLink = await this.prisma.link.findUnique({
            where: {code}
        });
        return FindLink ? LinkMapper.toDomain(FindLink) : null;
    }

    async findAll(): Promise<Link[]> {
        const links = await this.prisma.link.findMany();
        return links.map(LinkMapper.toDomain);
    }

    async updateLink(id: string, link: Link): Promise<Link> {
        try {
            const updated = await this.prisma.link.update({
                where: {id},
                data: LinkMapper.toPrisma(link)
            });

            return LinkMapper.toDomain(updated);
        } catch (error) {
            throw error;
        }
    }

    async  updateStatus(id: string, status:LinkState ): Promise<void> {
        try {
            await this.prisma.link.update({
                where: {id},
                data: {status}
            });
        }catch(error) {
            throw error;
        }
    }


}