<template src="./top-header.html"></template>
<script src="./top-header.js"></script>
<!-- Its own styles (#412), scoped to the component, so the header looks the same under the site's
and the app's global CSS (html.site-area / html.app-area, #130), which it never imports -->
<style lang="scss" src="./top-header.scss" scoped></style>
<!-- The account menu is teleported to <body>, out of reach of scoped styles: its rules are
global, but only for its own popper-class -->
<style lang="scss" src="./account-menu-popper.scss"></style>
