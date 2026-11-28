import { APP_PATH } from '@/core/app-path';

export let toggle_page_overlay = path => {
    const hidden = path === APP_PATH || path === `${APP_PATH}/`;
    document
        .querySelectorAll('.page-overlay')
        .forEach(el => el.classList.toggle('hidden', hidden));
};
