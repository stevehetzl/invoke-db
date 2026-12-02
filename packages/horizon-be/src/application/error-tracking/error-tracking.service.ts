import {
    BadRequestException,
    Injectable,
    NotFoundException,
    OnModuleDestroy
} from '@nestjs/common';
import { ErrorTrackingManager } from '@app/core/error-tracking/error-tracking.manager';
import {
    ALERTS_PER_HOUR,
    ErrorEvent,
    ErrorReportError,
    CapGroup,
    alert_text,
    cap_group,
    client_event,
    parse_error_query,
    server_event
} from '@app/core/error-tracking/error-tracking';
import { set_error_reporter } from '@app/core/error-tracking/report';
import {
    IssueError,
    admin_error_url,
    comment_body,
    issue_body,
    issue_labels,
    issue_title,
    should_file
} from '@app/core/error-tracking/error-issue';
import { GithubIssues, github_issues } from '@app/core/error-tracking/github-issues';
import { send_telegram, telegram_configured } from '@app/core/telegram/telegram';
import env from '@app/env';
import logger from '@app/logger';

const HOUR = 60 * 60 * 1000;

// Error tracking (#212): records the backend's unhandled errors (through report_error, which
// this service backs) and the frontend's reports, and tells the owner on Telegram when a new
// one appears. Recording never throws: a failure is only logged.
@Injectable()
export class ErrorTrackingService implements OnModuleDestroy {
    // This process's alerts in the current hour per cap group, so a flood of new errors can't
    // spam the chat, and frontend reports can't use up the backend's budget
    private alerts: Record<CapGroup, { hour_start: number; sent: number }> = {
        backend: { hour_start: 0, sent: 0 },
        frontend: { hour_start: 0, sent: 0 }
    };

    constructor(private readonly manager: ErrorTrackingManager) {
        set_error_reporter((source, ex, context) => this.record(server_event(source, ex, context)));
    }

    onModuleDestroy() {
        set_error_reporter(null);
    }

    // The clock and Telegram, replaceable in tests
    now: () => number = () => Date.now();
    notify: (text: string) => Promise<void> = async text => {
        if (telegram_configured()) await send_telegram(text);
    };
    // GitHub issues (#477), replaceable in tests
    github: GithubIssues = github_issues;

    async record(event: ErrorEvent) {
        let res;
        const now = this.now();
        try {
            res = await this.manager.record(event, now);
            if (res.is_new && res.stored) await this.alert(res.id, event, now);
        } catch (ex) {
            logger.warn(`Error tracking: not recorded: ${ex && ex.message}`);
            return;
        }
        if (res.stored) await this.issue(res, event, now);
    }

    /** A report from the frontend (`POST /errors`). */
    async record_client(body: any, user_agent: unknown, account_id: number | null) {
        let event: ErrorEvent;
        try {
            event = client_event(body, user_agent, account_id);
        } catch (ex) {
            if (ex instanceof ErrorReportError) throw new BadRequestException(ex.message);
            throw ex;
        }
        await this.record(event);
        return { recorded: true };
    }

    async list(query: any) {
        let q;
        try {
            q = parse_error_query(query);
        } catch (ex) {
            if (ex instanceof ErrorReportError) throw new BadRequestException(ex.message);
            throw ex;
        }
        return await this.manager.list(q);
    }

    async get(id: string) {
        const error = await this.manager.get(id);
        if (!error) throw new NotFoundException('Error not found');
        return error;
    }

    private async alert(id: string, event: ErrorEvent, now: number) {
        const group = cap_group(event.source);
        if (now - this.alerts[group].hour_start >= HOUR) {
            this.alerts[group] = { hour_start: now, sent: 0 };
        }
        const budget = this.alerts[group];
        if (budget.sent >= ALERTS_PER_HOUR[group]) return;
        if (!(await this.manager.claim_alert(id, now))) return;
        budget.sent++;
        const url = env.HORIZON_FE_PUB_HTTP_URL
            ? `${env.HORIZON_FE_PUB_HTTP_URL}/db/admin?error=${id}`
            : null;
        try {
            await this.notify(alert_text(event, url));
        } catch (ex) {
            logger.warn(`Error tracking: alert not sent: ${ex && ex.message}`);
        }
    }

    /**
     * The error's GitHub issue (#477), only with GITHUB_ISSUES_TOKEN: opened once the error is
     * seen often enough (should_file) and today's ISSUES_PER_DAY aren't used up; one per
     * fingerprint. A repeat comments on it at most once a day, reopening it if it was closed.
     * Separate from the Telegram alert and its budget; a failure is only logged.
     */
    private async issue(
        res: { id: string; count: number; issue_number: number | null },
        event: ErrorEvent,
        now: number
    ) {
        try {
            if (!this.github.configured()) return;
            if (res.issue_number) await this.comment_issue(res.id, now);
            else if (should_file(event.source, res.count)) await this.file_issue(res.id, now);
        } catch (ex) {
            logger.warn(`Error tracking: GitHub issue not updated: ${ex && ex.message}`);
        }
    }

    private async file_issue(id: string, now: number) {
        const doc = await this.manager.claim_issue(id, now);
        if (!doc) return;
        let filed = false;
        try {
            if (!(await this.manager.claim_issue_slot(now))) return;
            const error: IssueError = {
                id,
                source: doc.source,
                message: doc.message,
                top_frame: doc.top_frame ?? null,
                route: doc.route ?? null,
                page: doc.page ?? null,
                status: doc.status ?? null,
                count: Number(doc.count) || 0,
                first_seen: doc.first_seen ?? null,
                last_seen: doc.last_seen ?? null
            };
            const number = await this.github.create({
                title: issue_title(error.source, error.message),
                body: issue_body(error, admin_error_url(env.HORIZON_FE_PUB_HTTP_URL, id)),
                labels: issue_labels(error.source)
            });
            filed = true;
            await this.manager.set_issue(id, number, now);
        } finally {
            // No room today, or GitHub failed: a later occurrence may try again
            if (!filed) await this.manager.release_issue(id);
        }
    }

    private async comment_issue(id: string, now: number) {
        const doc = await this.manager.claim_issue_comment(id, now);
        if (!doc) return;
        const number = Number(doc.issue_number);
        const reopened = await this.github.reopen_if_closed(number);
        await this.github.comment(number, comment_body(doc.count, doc.last_seen, reopened));
    }
}
