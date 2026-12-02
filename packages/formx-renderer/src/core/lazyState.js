import { toJS, untracked } from "@formily/reactive";
import { isQuery, isGeneralField } from "@formily/core";

const LAZY_FEEDBACK_KEYS = {
    errors: true,
    warnings: true,
    successes: true,
    valid: true,
    invalid: true
};

const RESERVED_PROPERTIES = {
    form: true,
    parent: true,
    props: true,
    caches: true,
    requests: true,
    disposers: true,
    heart: true,
    graph: true,
    indexes: true,
    fields: true,
    lifecycles: true,
    componentType: true,
    componentProps: true,
    decoratorType: true,
    decoratorProps: true
};

/**
 * 惰性序列化 Form / Field 状态快照：
 * 将 errors / warnings / successes / valid / invalid 延迟为按需计算的 enumerable getter。
 * 这样在调用 getFieldState / getFormState / getFormGraph 读取普通属性（如 value / component / visible）时：
 * 1. 不会触发全表扫描式的 form.queryFeedbacks()；
 * 2. 不会激活 form.errors / field.errors / field.valid / field.invalid 等 computed 对 form.fields 的订阅，
 *    避免每次 createField 写入 form.fields 时引发数千个 computed 的级联脏标记。
 * 3. 调用方若显式访问这 5 个属性，仍会按需计算并缓存，保持 100% API 兼容。
 */
export function serializeStateLazy(model) {
    if (!model) {
        return undefined;
    }
    const results = {};
    for (const key in model) {
        if (!Object.prototype.hasOwnProperty.call(model, key)) {
            continue;
        }
        if (RESERVED_PROPERTIES[key]) {
            continue;
        }
        if (LAZY_FEEDBACK_KEYS[key]) {
            let evaluated = false;
            let cachedVal;
            Object.defineProperty(results, key, {
                enumerable: true,
                configurable: true,
                get() {
                    if (!evaluated) {
                        evaluated = true;
                        cachedVal = toJS(model[key]);
                    }
                    return cachedVal;
                },
                set(val) {
                    evaluated = true;
                    cachedVal = val;
                }
            });
            continue;
        }
        if (key === "address" || key === "path") {
            results[key] = model[key]?.toString?.() ?? model[key];
            continue;
        }
        const value = model[key];
        if (typeof value === "function") {
            continue;
        }
        results[key] = toJS(value);
    }
    return results;
}

export function wrapFieldGetState(field) {
    if (field && !field.__lazyGetStatePatched) {
        const origGetState = field.getState;
        field.getState = getter => {
            if (typeof getter === "function") {
                return origGetState(getter);
            }
            return serializeStateLazy(field);
        };
        Object.defineProperty(field, "__lazyGetStatePatched", {
            value: true,
            enumerable: false,
            configurable: true
        });
    }
    return field;
}

export function patchFormLazyState(form) {
    if (!form || form.__lazyStatePatched) {
        return form;
    }
    Object.defineProperty(form, "__lazyStatePatched", {
        value: true,
        enumerable: false,
        configurable: true
    });

    const origGetState = form.getState;
    const lazyFormGetState = getter => {
        if (typeof getter === "function") {
            return origGetState(getter);
        }
        return serializeStateLazy(form);
    };
    form.getState = lazyFormGetState;
    form.getFormState = lazyFormGetState;

    const origGetFieldState = form.getFieldState;
    form.getFieldState = (pattern, payload) => {
        if (typeof payload === "function") {
            return origGetFieldState(pattern, payload);
        }
        if (isQuery(pattern)) {
            return serializeStateLazy(pattern.take());
        }
        if (isGeneralField(pattern)) {
            return serializeStateLazy(pattern);
        }
        const field = form.query(pattern).take();
        return serializeStateLazy(field);
    };

    const lazyGetGraph = () => {
        return untracked(() => {
            const graph = {};
            graph[""] = serializeStateLazy(form);
            const fields = form.fields;
            for (const identifier in fields) {
                if (Object.prototype.hasOwnProperty.call(fields, identifier)) {
                    const field = fields[identifier];
                    if (field) {
                        graph[identifier] = serializeStateLazy(field);
                    }
                }
            }
            return graph;
        });
    };
    form.getFormGraph = lazyGetGraph;
    if (form.graph) {
        form.graph.getGraph = lazyGetGraph;
    }

    [
        "createField",
        "createArrayField",
        "createObjectField",
        "createVoidField"
    ].forEach(method => {
        const orig = form[method];
        if (typeof orig === "function") {
            form[method] = (...args) => wrapFieldGetState(orig(...args));
        }
    });

    return form;
}
