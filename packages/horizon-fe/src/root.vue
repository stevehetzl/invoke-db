<script>
import { http } from '@/core/http';
import { store } from '@/store';

// Loads the runtime env (public/env.txt) once, then renders the site or the app (see router.js).
// The app's shell is kept alive (#418): going to a site page (the Docs) deactivates it instead
// of unmounting it, so coming back finds the open tabs, the tree and the grids as they were.
// Only the app: a kept-alive shell must not follow the other area's routes (app.vue pins its
// own), and the site's pages have nothing to keep.
export default {
    name: 'Root',

    data: () => {
        return {
            loaded: false
        };
    },

    async created() {
        const env = await http.get(`/env.txt?${new Date().getTime()}`);
        store.set('env', JSON.parse(env));
        this.loaded = true;
    }
};
</script>

<template>
    <router-view v-if="loaded" v-slot="{ Component }">
        <keep-alive :include="['App']">
            <component :is="Component" />
        </keep-alive>
    </router-view>
</template>
