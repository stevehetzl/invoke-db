import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { TAB_HEADER, parse_tab } from '@app/core/live/live-change';
import { run_with_tab } from '@app/core/live/request-tab';

// Every HTTP route (#458): runs the handler with the app's tab id (its `X-InvokeDB-Tab` header)
// in scope, so the live-change messages a change sends say which tab made it.
@Injectable()
export class RequestTabInterceptor implements NestInterceptor {
    intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
        if (context.getType() !== 'http') return next.handle();
        const req = context.switchToHttp().getRequest();
        const tab = parse_tab(req && req.headers ? req.headers[TAB_HEADER] : null);
        return new Observable(subscriber =>
            run_with_tab(tab, () => next.handle().subscribe(subscriber))
        );
    }
}
