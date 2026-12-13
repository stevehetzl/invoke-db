export const error_manager = {
    /**
     * What to tell the user when the backend refuses a request, such as a table or folder
     * name it doesn't take (#526): the first rule message for `prop` if the answer carries
     * `rules`, else the answer's `message` (Nest's ValidationPipe puts the validator's message
     * there, e.g. "A name can only have letters, digits, spaces, - and _"), else `fallback`.
     * @param {string} prop
     * @param {any} ex the rejected request's error body
     * @param {string} fallback
     * @returns {string}
     */
    refusal_msg: (prop, ex, fallback) => {
        if (!ex || typeof ex !== 'object') return fallback;
        const rules = Array.isArray(ex.rules) ? ex.rules : null;
        const rule_msg = rules && error_manager.first_rule_msg(prop, rules);
        if (rule_msg) return rule_msg;
        const message = typeof ex.message === 'string' ? ex.message.trim() : '';
        // "Validation error" only says that rules came, and none was for `prop`
        if (message && !(rules && message === 'Validation error'))
            return message;
        return fallback;
    },

    rule_msgs: (prop, rules) => {
        if (!prop) throw new Error('Must provide a property');

        if (!rules) return null;

        const filtered = rules.filter(r => r.property === prop);

        const rule = filtered[0];

        if (!rule || !rule.constraints) return null;

        return Object.keys(rule.constraints).map(key => rule.constraints[key]);
    },

    first_rule_msg: (prop, rules) => {
        if (!prop) throw new Error('Must provide a property');

        if (!rules) return null;

        return rules
            .filter(r => {
                return r.property === prop;
            })
            .reduce((a, c) => {
                let value = null;
                Object.keys(c.constraints).forEach(key => {
                    if (!value) value = c.constraints[key];
                });
                return value;
            }, '');
    },

    last_rule_msg: (prop, rules) => {
        if (!prop) throw new Error('Must provide a property');

        if (!rules) return null;

        return rules
            .filter(r => {
                return r.property === prop;
            })
            .reduce((a, c) => {
                let value = null;
                Object.keys(c.constraints).forEach(
                    key => (value = c.constraints[key])
                );
                return value;
            }, '');
    }
};
