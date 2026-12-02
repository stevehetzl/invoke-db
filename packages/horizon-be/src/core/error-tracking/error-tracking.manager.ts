import { Injectable } from '@nestjs/common';
import { MongoDbCollections } from '../mongodb/collections';
import {
    ALERT_EVERY_MS,
    CapGroup,
    ErrorEvent,
    ErrorListQuery,
    KEEP_DAYS,
    MAX_FINGERPRINTS,
    cap_group,
    cap_group_sources,
    fingerprint
} from './error-tracking';
import { COMMENT_EVERY_MS, FILE_CLAIM_MS, ISSUES_PER_DAY, issue_day } from './error-issue';

const ERRORS = 'tracking:error';
// Issues opened per UTC day (#477), one small document a day, shared by every process
const ISSUE_DAYS = 'tracking:error_issue_day';
const ISSUE_DAYS_KEEP_SECONDS = 7 * 24 * 60 * 60;
// The fingerprint count is read again at most this often (the cap on new ones)
const COUNT_EVERY_MS = 60 * 1000;

export interface ErrorGroup {
    id: string;
    source: string;
    message: string;
    top_frame: string | null;
    count: number;
    first_seen: number | null;
    last_seen: number | null;
    route: string | null;
    status: number | null;
    account_id: number | null;
    page: string | null;
    kind: string | null;
}

const time = (d: any): number | null => {
    if (!d) return null;
    const t = new Date(d).getTime();
    return Number.isFinite(t) ? t : null;
};

const group_of = (doc: any): ErrorGroup => ({
    id: doc._id,
    source: doc.source,
    message: doc.message,
    top_frame: doc.top_frame ?? null,
    count: Number(doc.count) || 0,
    first_seen: time(doc.first_seen),
    last_seen: time(doc.last_seen),
    route: doc.route ?? null,
    status: doc.status ?? null,
    account_id: doc.account_id ?? null,
    page: doc.page ?? null,
    kind: doc.kind ?? null
});

// The errors (#212): one document per fingerprint in the tracking DB (shared, not per account:
// account_id is only the last account it happened to), with its count, first and last time seen
// and the latest occurrence's details. A TTL index on last_seen drops an error KEEP_DAYS after
// it was last seen.
@Injectable()
export class ErrorTrackingManager {
    private indexed = false;
    private days_indexed = false;
    private counted: Partial<Record<CapGroup, { at: number; count: number }>> = {};

    constructor(private _collections: MongoDbCollections) {}

    private async collection() {
        const c = await this._collections.get_shared_tracking_collection(ERRORS);
        if (!this.indexed) {
            await c.createIndex(
                { last_seen: 1 },
                { expireAfterSeconds: KEEP_DAYS * 24 * 60 * 60, name: 'last_seen_ttl' }
            );
            await c.createIndex({ source: 1, last_seen: -1 });
            this.indexed = true;
        }
        return c;
    }

    // Each cap group's fingerprints are counted separately, so one group filling its cap (the
    // public frontend reports) never stops the other's new errors from being stored
    private async room_for_new(c: any, group: CapGroup, now: number) {
        let counted = this.counted[group];
        if (!counted || now - counted.at > COUNT_EVERY_MS) {
            const count = await c.countDocuments({ source: { $in: cap_group_sources(group) } });
            counted = this.counted[group] = { at: now, count };
        }
        return counted.count < MAX_FINGERPRINTS[group];
    }

    private async issue_days() {
        const c = await this._collections.get_shared_tracking_collection(ISSUE_DAYS);
        if (!this.days_indexed) {
            await c.createIndex(
                { at: 1 },
                { expireAfterSeconds: ISSUE_DAYS_KEEP_SECONDS, name: 'at_ttl' }
            );
            this.days_indexed = true;
        }
        return c;
    }

    /**
     * Counts an occurrence. `is_new` when the fingerprint wasn't stored before (or was dropped);
     * `stored` false when it was new but the cap on fingerprints is reached. `count` is the
     * count with this occurrence, `issue_number` its GitHub issue's (#477), if it has one.
     */
    async record(
        event: ErrorEvent,
        now: number
    ): Promise<{
        id: string;
        is_new: boolean;
        stored: boolean;
        count: number;
        issue_number: number | null;
    }> {
        const c = await this.collection();
        const id = fingerprint(event.source, event.message, event.top_frame);
        const at = new Date(now);
        const update = {
            $setOnInsert: { source: event.source, first_seen: at },
            $set: {
                message: event.message,
                top_frame: event.top_frame,
                stack: event.stack,
                route: event.route,
                status: event.status,
                account_id: event.account_id,
                page: event.page,
                user_agent: event.user_agent,
                kind: event.kind,
                last_seen: at
            },
            $inc: { count: 1 }
        };
        const group = cap_group(event.source);
        const upsert = await this.room_for_new(c, group, now);
        let before;
        try {
            before = await c.findOneAndUpdate({ _id: id } as any, update, {
                upsert,
                returnDocument: 'before'
            });
        } catch (ex) {
            // 11000 = duplicate key: another process stored it first, so it's no longer new
            if (ex.code !== 11000) throw ex;
            const after = await c.findOneAndUpdate({ _id: id } as any, update, {
                returnDocument: 'after'
            });
            return {
                id,
                is_new: false,
                stored: true,
                count: Number(after?.count) || 1,
                issue_number: after?.issue_number ?? null
            };
        }
        if (before) {
            return {
                id,
                is_new: false,
                stored: true,
                count: (Number(before.count) || 0) + 1,
                issue_number: before.issue_number ?? null
            };
        }
        if (upsert && this.counted[group]) this.counted[group].count++;
        return { id, is_new: true, stored: upsert, count: 1, issue_number: null };
    }

    /**
     * Claims filing the fingerprint's issue (#477), so only one process opens it: answers the
     * error's document, or null when it has an issue or another process is filing it.
     */
    async claim_issue(id: string, now: number): Promise<any | null> {
        const c = await this.collection();
        return await c.findOneAndUpdate(
            {
                _id: id,
                issue_number: { $exists: false },
                $or: [
                    { issue_claimed_at: { $exists: false } },
                    { issue_claimed_at: { $lte: new Date(now - FILE_CLAIM_MS) } }
                ]
            } as any,
            { $set: { issue_claimed_at: new Date(now) } },
            { returnDocument: 'after' }
        );
    }

    /** Gives a claim back (no room today, or GitHub failed), so a later occurrence retries. */
    async release_issue(id: string) {
        const c = await this.collection();
        await c.updateOne({ _id: id, issue_number: { $exists: false } } as any, {
            $unset: { issue_claimed_at: '' }
        });
    }

    /** Keeps the issue's number on the fingerprint; its opening counts as today's comment. */
    async set_issue(id: string, number: number, now: number) {
        const c = await this.collection();
        await c.updateOne({ _id: id } as any, {
            $set: { issue_number: number, issue_commented_at: new Date(now) },
            $unset: { issue_claimed_at: '' }
        });
    }

    /** Takes one of today's ISSUES_PER_DAY filings, across processes: false when none is left. */
    async claim_issue_slot(now: number): Promise<boolean> {
        const c = await this.issue_days();
        try {
            const res = await c.updateOne(
                { _id: issue_day(now), count: { $lt: ISSUES_PER_DAY } } as any,
                { $inc: { count: 1 }, $setOnInsert: { at: new Date(now) } },
                { upsert: true }
            );
            return res.modifiedCount === 1 || res.upsertedCount === 1;
        } catch (ex) {
            // 11000: today's document is full, so the upsert tried to insert it again
            if (ex.code === 11000) return false;
            throw ex;
        }
    }

    /**
     * Claims the fingerprint's "seen again" comment: answers its document at most once per
     * COMMENT_EVERY_MS, across processes, else null.
     */
    async claim_issue_comment(id: string, now: number): Promise<any | null> {
        const c = await this.collection();
        return await c.findOneAndUpdate(
            {
                _id: id,
                issue_number: { $exists: true },
                $or: [
                    { issue_commented_at: { $exists: false } },
                    { issue_commented_at: { $lte: new Date(now - COMMENT_EVERY_MS) } }
                ]
            } as any,
            { $set: { issue_commented_at: new Date(now) } },
            { returnDocument: 'after' }
        );
    }

    /** Claims the fingerprint's alert: true at most once per ALERT_EVERY_MS, across processes. */
    async claim_alert(id: string, now: number): Promise<boolean> {
        const c = await this.collection();
        const res = await c.updateOne(
            {
                _id: id,
                $or: [
                    { alerted_at: { $exists: false } },
                    { alerted_at: { $lte: new Date(now - ALERT_EVERY_MS) } }
                ]
            } as any,
            { $set: { alerted_at: new Date(now) } }
        );
        return res.modifiedCount === 1;
    }

    /** The admin list, last seen first (no stacks). */
    async list(q: ErrorListQuery) {
        const c = await this.collection();
        const filter: any = q.source ? { source: q.source } : {};
        const [docs, total] = await Promise.all([
            c
                .find(filter, { projection: { stack: 0, user_agent: 0 } })
                .sort({ last_seen: -1 })
                .skip((q.page - 1) * q.limit)
                .limit(q.limit)
                .toArray(),
            c.countDocuments(filter)
        ]);
        return { errors: docs.map(group_of), total, page: q.page, limit: q.limit };
    }

    /** One error with its latest stack, or null. */
    async get(id: string) {
        if (typeof id !== 'string' || !/^[0-9a-f]{24}$/.test(id)) return null;
        const c = await this.collection();
        const doc = await c.findOne({ _id: id } as any);
        if (!doc) return null;
        return { ...group_of(doc), stack: doc.stack ?? null, user_agent: doc.user_agent ?? null };
    }
}
