import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { AuditService } from "../audit/audit.service";
import { NotificationsService } from "../notifications/notifications.service";
import { randomUUID } from "node:crypto";
import { HostingAssistant } from "../portal/portal.module";
import { Ticket, TicketDocument, TicketStatus } from "./ticket.schema";

const STATUSES: TicketStatus[] = ["open", "in_progress", "waiting", "closed"];

@Injectable()
export class TicketsService {
  constructor(
    @InjectModel(Ticket.name) private readonly tickets: Model<TicketDocument>,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly assistant: HostingAssistant,
  ) {}

  private assertBody(body: unknown): string {
    if (typeof body !== "string" || body.trim().length < 1 || body.trim().length > 4000) {
      throw new BadRequestException("Message must be 1–4000 characters");
    }
    return body.trim();
  }

  /** Any authenticated user can create a ticket for themselves. */
  async create(ownerId: string, ownerRole: string, dto: { subject?: unknown; body?: unknown; priority?: unknown; aiConsent?: unknown }) {
    const subject = typeof dto.subject === "string" ? dto.subject.trim() : "";
    if (subject.length < 3 || subject.length > 120) {
      throw new BadRequestException("Subject must be 3–120 characters");
    }
    const body = this.assertBody(dto.body);
    const priority = ["low", "normal", "high"].includes(String(dto.priority)) ? (String(dto.priority) as Ticket["priority"]) : "normal";
    const aiConsent=dto.aiConsent===true && !["owner","admin","staff"].includes(ownerRole);
    const aiEnabled=aiConsent && (await this.assistant.state()).enabled;
    const ticket = await this.tickets.create({
      aiConsent,aiEnabled,
      subject,
      priority,
      ownerId: new Types.ObjectId(ownerId),
      messages: [{ authorId: new Types.ObjectId(ownerId), authorRole: ownerRole, body, at: new Date() }],
    });
    await this.audit.log({ actorId: ownerId, action: "tickets.create", targetType: "ticket", targetId: ticket._id!.toString() });
    await this.notifications.ticketAlert(String(ticket._id),"New support ticket",subject,undefined,ownerId);
    if(aiEnabled) await this.scheduleAI(String(ticket._id));
    return ticket;
  }

  /** Customers see only their own tickets; staff sees all. */
  async listFor(user: { id: string; role: string }, status?: string) {
    const filter: Record<string, unknown> = {};
    if (!["owner", "admin", "staff"].includes(user.role)) {filter.ownerId = new Types.ObjectId(user.id);filter.customerArchived={$ne:true};}
    if (status && STATUSES.includes(status as TicketStatus)) filter.status = status;
    const [rows,unread]=await Promise.all([this.tickets.find(filter).sort({updatedAt:-1}).limit(100).populate("ownerId","username email").lean(),this.notifications.unreadTickets(user.id)]);
    const ids=new Set(unread);
    return rows.map(row=>({...row,unread:ids.has(String(row._id))}));
  }

  /** Ownership enforced: only the ticket owner or staff may read it. */
  async get(id: string, user: { id: string; role: string }) {
    const ticket = await this.tickets.findById(id).populate("ownerId", "username email");
    if (!ticket) throw new NotFoundException("Ticket not found");
    const isStaff = ["owner", "admin", "staff"].includes(user.role);
    if (!isStaff && (ticket.ownerId?._id?.toString() !== user.id || ticket.customerArchived)) {
      throw new ForbiddenException("This ticket belongs to another customer");
    }
    return ticket;
  }

  async reply(id: string, user: { id: string; role: string }, body: unknown) {
    const ticket = await this.get(id, user); // ownership check inside
    const text = this.assertBody(body);
    if (ticket.status === "closed" && !["owner", "admin", "staff"].includes(user.role)) {
      throw new ForbiddenException("This ticket is closed");
    }
    const staff=["owner","admin","staff"].includes(user.role);
    const change=staff?{aiEnabled:false,aiJob:"",status:ticket.status==="closed"?"closed":"waiting"}:{status:"open",aiJob:""};
    const updated=await this.tickets.findOneAndUpdate({_id:id,...(!staff?{status:{$ne:"closed"}}:{})},{$push:{messages:{authorId:new Types.ObjectId(user.id),authorRole:user.role,body:text,at:new Date()}},$set:change},{new:true});
    if(!updated)throw new ForbiddenException("Ticket is closed");
    if(!staff||!ticket.customerArchived)await this.notifications.ticketAlert(id,staff?"Support replied":"New support message",ticket.subject,staff?String(ticket.ownerId._id):undefined,user.id);
    await this.audit.log({actorId:user.id,action:"tickets.reply",targetType:"ticket",targetId:id});
    if(!staff&&updated.aiEnabled){
      if(/(?:talk|speak|chat|connect|transfer|escalate)\s+(?:me\s+)?(?:to|with)\s+(?:a\s+|an\s+|the\s+)?(?:human|admin|staff|support agent)|(?:human|admin)\s+(?:please|support)/i.test(text))return this.toggleAI(id,user,false);
      await this.scheduleAI(id);
    }
    return updated;
  }

  async read(id:string,user:{id:string;role:string},through:unknown){
    await this.get(id,user);
    const date=new Date(typeof through==="string"?through:"");
    if(!Number.isFinite(date.getTime()))throw new BadRequestException("Invalid read timestamp");
    await this.notifications.readTicket(user.id,id,new Date(Math.min(date.getTime(),Date.now())));
    return {ok:true};
  }
  async toggleAI(id:string,user:{id:string;role:string},enabled:unknown){
    const ticket=await this.get(id,user);
    if(typeof enabled!=="boolean")throw new BadRequestException("Invalid AI setting");
    if(enabled&&(!["owner","admin","staff"].includes(user.role)||!ticket.aiConsent||ticket.customerArchived||ticket.status==="closed"))throw new ForbiddenException("AI requires customer consent and an open ticket");
    if(enabled&&!(await this.assistant.state()).enabled)throw new BadRequestException("Assistant is not configured");
    const updated=await this.tickets.findByIdAndUpdate(id,{$set:{aiEnabled:enabled,aiJob:"",...(enabled?{handoffSummary:""}:{handoffSummary:this.summarize(ticket.messages)})}},{new:true});
    await this.audit.log({actorId:user.id,action:"tickets.ai.toggle",targetId:id,detail:String(enabled)});
    if(!enabled)await this.notifications.ticketAlert(id,"Ticket handed to support",ticket.subject,undefined,user.id);
    else if(ticket.messages.at(-1)?.authorRole==="customer")await this.scheduleAI(id);
    return updated;
  }
  private summarize(messages: {authorRole:string;body:string}[]){
    return messages.filter(m=>m.authorRole!=="ai").slice(-6).map(m=>m.authorRole+": "+m.body.slice(0,500)).join("\n")||"Review the ticket conversation.";
  }
  private async scheduleAI(id:string){
    const job=randomUUID();
    const ticket=await this.tickets.findOneAndUpdate({_id:id,aiEnabled:true,aiConsent:true,status:{$ne:"closed"},customerArchived:{$ne:true}},{$set:{aiJob:job}},{new:true});
    if(!ticket)return;
    void this.runAI(id,job,ticket).catch(()=>{ /* ticket stays available for human support */ });
  }
  private async runAI(id:string,job:string,ticket:TicketDocument){
    let answer="",handoff=false;
    try{
      const messages=ticket.messages.slice(-8).map(m=>({role:m.authorRole==="customer"?"user":"assistant",content:m.body.slice(0,2000).replace(/(?:sk-or-|Bearer\s+)[A-Za-z0-9_-]+/gi,"[redacted]")}));
      answer=await this.assistant.ticketReply(ticket.subject,messages);
      handoff=!/^REPLY:/i.test(answer)||ticket.messages.filter(m=>m.authorRole==="ai").length>=4;
    }catch{handoff=true;}
    const filter={_id:id,aiJob:job,aiEnabled:true,status:{$ne:"closed" as const},customerArchived:{$ne:true}};
    const body=handoff?"I’m passing this ticket to the support team so they can help further.":answer.replace(/^REPLY:\s*/i,"").trim().slice(0,4000);
    const updated=await this.tickets.findOneAndUpdate(filter,{$push:{messages:{authorRole:"ai",body:body||"Could you share more about the issue?",at:new Date()}},$set:{aiJob:"",...(handoff?{aiEnabled:false,handoffSummary:this.summarize(ticket.messages)+(answer?"\nAssistant: "+answer.slice(0,1000):"")}:{})}},{new:true});
    if(updated){
      await this.notifications.ticketAlert(id,"Support assistant replied",ticket.subject,String(ticket.ownerId));
      if(handoff)await this.notifications.ticketAlert(id,"Human support requested",ticket.subject);
    }
  }

  /** Staff-only status transitions. */
  async setStatus(id: string, user: { id: string; role: string }, status: unknown) {
    if (!["owner", "admin", "staff"].includes(user.role)) {
      throw new ForbiddenException("Only staff can change ticket status");
    }
    if (!STATUSES.includes(String(status) as TicketStatus)) {
      throw new BadRequestException("Invalid status");
    }
    const ticket = await this.tickets.findById(id);
    if (!ticket) throw new NotFoundException("Ticket not found");
    ticket.status = String(status) as TicketStatus;
    if(ticket.status==="closed"){ticket.aiEnabled=false;ticket.aiJob="";}
    await ticket.save();
    if(!ticket.customerArchived)await this.notifications.ticketAlert(id,`Ticket update: ${ticket.subject}`,`Status changed to ${ticket.status}`,String(ticket.ownerId));
    await this.audit.log({ actorId: user.id, action: "tickets.status", targetId: id, detail: String(status) });
    return ticket;
  }

  /** Staff-only permanent deletion, recorded in the audit log. */
  async delete(id: string, user: { id: string; role: string }) {
    if (!["owner", "admin", "staff"].includes(user.role)) {
      await this.get(id,user);
      await this.tickets.updateOne({_id:id,ownerId:new Types.ObjectId(user.id)},{$set:{customerArchived:true,aiEnabled:false,aiJob:""}});
      await this.notifications.archiveTicket(id,user.id);
      await this.audit.log({actorId:user.id,action:"tickets.customer.archive",targetId:id});
      return {ok:true};
    }
    const ticket = await this.tickets.findById(id);
    if (!ticket) throw new NotFoundException("Ticket not found");
    await this.tickets.deleteOne({ _id: ticket._id });
    await this.notifications.archiveTicket(id);
    await this.audit.log({ actorId: user.id, action: "tickets.delete", targetType: "ticket", targetId: id, sensitive: true });
    return { ok: true };
  }

  async stats() {
    const [open, inProgress, waiting, closed] = await Promise.all([
      this.tickets.countDocuments({ status: "open" }),
      this.tickets.countDocuments({ status: "in_progress" }),
      this.tickets.countDocuments({ status: "waiting" }),
      this.tickets.countDocuments({ status: "closed" }),
    ]);
    return { open, inProgress, waiting, closed, total: open + inProgress + waiting + closed };
  }
}

