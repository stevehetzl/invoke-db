<template>
    <div class="app" v-if="loaded">
        <!-- The one header of the site and the app (#412), fixed at the top of every site page;
        the pages leave room for it (.main-content, .main-body in stylesheet.scss) -->
        <div class="site-header">
            <top-header></top-header>
        </div>
        <router-view />
    </div>
</template>
<script>
// The public site's shell (marketing, login, signup). It owns the site's global CSS, scoped
// to <html class="site-area">; see router.js.
import './site-area.scss';

import cookies from 'js-cookie';
import { store } from '@/store';
import { auth_http } from '@/core/context/account/auth-http';
import TopHeader from '@/components/top-header';

export default {
    data: () => {
        return {
            loaded: false
        };
    },
    name: 'Site',
    components: { 'top-header': TopHeader },
    async created() {
        const token = cookies.get('token');
        if (token) {
            try {
                const account = await auth_http.authorize(token);
                store.set('account', account);
            } catch (ex) {
                cookies.remove('token');
            }
        }

        this.loaded = true;
    }
};
</script>
<style scoped>
.site-header {
    position: fixed;
    z-index: 200;
    top: 0;
    left: 0;
    width: 100%;
}
</style>
