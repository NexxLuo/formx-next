import { autorun, untracked } from "@formily/reactive";
import { getExpressionVar, replacePathKey } from "./utils";

export function linkageTabPaneVisible(instance, key, path, value) {
    if (typeof value === "boolean") {
        let tabpaneKey = key;
        let tabpanePath = path.split("." + tabpaneKey);
        let tabKey = "";

        if (tabpanePath.length > 1) {
            tabKey = tabpanePath[0];
        }

        if (tabKey) {
            instance.setFieldState(tabKey, state => {
                const prevHiddenKeys = state.componentProps.hiddenKeys || [];

                const nextHiddenKeys = prevHiddenKeys.slice();
                let i = prevHiddenKeys.indexOf(key);
                if (value === true) {
                    if (i > -1) {
                        nextHiddenKeys.splice(i, 1);
                    }
                } else {
                    if (i === -1) {
                        nextHiddenKeys.push(key);
                    }
                }
                state.componentProps.hiddenKeys = nextHiddenKeys;
            });
        }
    }
}

export function setExtraNameFieldVisibility(state, form, visible) {
    let extraNameFieldKey =
        state.componentProps?.["x-extra-props"]?.extraNameFieldKey;

    if (extraNameFieldKey) {
        let extraNameFieldPath = replacePathKey(
            state.path.toString(),
            extraNameFieldKey
        );
        if (extraNameFieldPath) {
            form.setFieldState(extraNameFieldPath, state => {
                if (visible === true) {
                    state.display = "hidden";
                } else {
                    state.display = "none";
                }
            });
        }
    }
}

export function linkageVisibility(linkageItem, instance, _evaluator, schema) {
    //隐藏联动
    if (linkageItem.visibility instanceof Array) {
        linkageItem.visibility.forEach(d => {
            let _expressionVar = getExpressionVar(d.name, schema?.path);
            if (d.component === "tabpane") {
                let res = _evaluator.evaluate(d.expression, _expressionVar);
                linkageTabPaneVisible(instance, d.name, d.path, !res);
            } else {
                instance.setFieldState(d.name, state => {
                    //此处不能判断state.mounted,因为如果父级也被隐藏，mounted将为false，这样就没法实现isChainHidden
                    //执行表达式
                    let res = _evaluator.evaluate(d.expression, _expressionVar);
                    if (d.hiddenValue === true) {
                        if (res === true) {
                            //bug fixed : 如果不添加displayName === "VoidField"判断会导致父级容器隐藏为none时，再次显示子级表格，表格值部分丢失
                            state.display =
                                state.displayName === "VoidField"
                                    ? "hidden"
                                    : "none";
                        } else {
                            state.display = "visible";
                        }
                        //如果id值不可见，则对应的name值也应该不可见
                        setExtraNameFieldVisibility(state, instance, !res);
                        //
                    } else {
                        if (res === true) {
                            state.display = "hidden";
                        } else {
                            state.display = "visible";
                        }
                    }
                });
            }
        });
    }
}

/**
 * 如果父级已被隐藏，或者是条件隐藏，则不响应该父级容器的级联隐藏属性(isChainHidden)
 * @param {*} field 
 * @returns 
 */
const isControledHidden = (field) => {
    let bl = false;

    if (field) {
        let visibility = field.componentProps?.["x-extra-props"]?.visibility;
        if (typeof visibility === "object" && visibility) {
            if (visibility.type === "expression" || visibility.type === "hidden") {
                bl = true;
            } else {
                let allOptions = field.form.formActions.getOptions() || {};
                let fieldOptions = allOptions[field.path.toString()];
                if (fieldOptions && fieldOptions.visible === false) {
                    bl = true;
                }
            }
        }
    }

    return bl
}

export function observerChainHidden($) {
    // 按表单实例维护"父容器地址 -> 直接子字段集合"，避免在 autorun 中调用通配符
    // field.query(parentPath + ".*") 导致订阅整张 form.fields 的 ITERATION_KEY。
    const parentChildrenMap = new Map();

    $("onFieldInit", "*").subscribe((field, form) => {
        const fieldAddress = field.address.toString();
        if (fieldAddress.indexOf("__DATA__") > -1) {
            return;
        }

        const parent = untracked(() => field.parent);
        if (!parent) {
            return;
        }

        const parentExtraProps = untracked(
            () => parent.componentProps?.["x-extra-props"]
        );
        const needChainHidden = Boolean(parentExtraProps?.isChainHidden);
        const needAutoCollapse = Boolean(
            parentExtraProps?.autoCollapse &&
                ["FieldSet", "Card"].indexOf(parentExtraProps.name) > -1
        );

        // 绝大多数普通字段/表格单元格的父容器未开启 isChainHidden / autoCollapse，
        // 直接跳过，不再为其创建多余的 autorun。
        if (!needChainHidden && !needAutoCollapse) {
            return;
        }

        const parentPath = parent.address.toString();
        let childrenSet = parentChildrenMap.get(parentPath);
        if (!childrenSet) {
            childrenSet = new Set();
            parentChildrenMap.set(parentPath, childrenSet);
        }
        childrenSet.add(field);
        field.disposers.push(() => {
            const set = parentChildrenMap.get(parentPath);
            if (set) {
                set.delete(field);
                if (set.size === 0) {
                    parentChildrenMap.delete(parentPath);
                }
            }
        });

        if (needChainHidden) {
            const parentDepth = parentPath.split(".").length;
            const disposeChainHidden = autorun(() => {
                if (!form.mounted) {
                    return;
                }
                // 仅追踪当前子字段的 selfDisplay，变化时在 untracked 内 O(直接子项数) 重算父容器显隐
                void field.selfDisplay;

                untracked(() => {
                    if (isControledHidden(parent)) {
                        return;
                    }
                    const siblings = parentChildrenMap.get(parentPath);
                    if (!siblings || siblings.size === 0) {
                        return;
                    }
                    let hasAny = false;
                    let hasVisible = false;
                    siblings.forEach(_field => {
                        const addr = _field.address.toString();
                        if (
                            form.fields[addr] !== _field ||
                            addr.split(".").length !== parentDepth + 1
                        ) {
                            return;
                        }
                        hasAny = true;
                        if (
                            _field.selfDisplay === "none" ||
                            _field.selfDisplay === "hidden"
                        ) {
                            return;
                        }
                        const ep =
                            _field.componentProps?.["x-extra-props"] || {};
                        if (ep.isTableColumn === true) {
                            return;
                        }
                        hasVisible = true;
                    });
                    if (hasAny) {
                        const nextHidden = !hasVisible;
                        if (parent.hidden !== nextHidden) {
                            parent.setState({ hidden: nextHidden });
                        }
                    }
                });
            });
            field.disposers.push(disposeChainHidden);
        }

        if (needAutoCollapse) {
            const fieldExtraProps = untracked(
                () => field.componentProps?.["x-extra-props"]
            );
            // autoCollapse 仅在容器内只有一个非 VoidField 子级且该子级为 ArrayTable 时生效
            if (fieldExtraProps?.name === "ArrayTable") {
                const parentDepth = parentPath.split(".").length;
                const disposeAutoCollapse = autorun(() => {
                    if (!form.mounted) {
                        return;
                    }
                    if (
                        parent.visible !== true ||
                        parent.hidden !== false ||
                        parent.componentProps?.activeKeyInputed === true
                    ) {
                        return;
                    }
                    if (field.loading) {
                        return;
                    }
                    const arrayValue = field.value;
                    const hasValue =
                        Array.isArray(arrayValue) && arrayValue.length > 0;

                    untracked(() => {
                        if (isControledHidden(parent)) {
                            return;
                        }
                        const siblings = parentChildrenMap.get(parentPath);
                        if (!siblings) {
                            return;
                        }
                        let nonVoidDirectCount = 0;
                        siblings.forEach(_field => {
                            const addr = _field.address.toString();
                            if (form.fields[addr] !== _field) {
                                return;
                            }
                            const depth = addr.split(".").length;
                            const isVoidField =
                                _field.displayName?.toLowerCase() ===
                                "voidfield";
                            if (!isVoidField && depth === parentDepth + 1) {
                                nonVoidDirectCount++;
                            }
                        });
                        if (nonVoidDirectCount === 1) {
                            const prevActiveKey =
                                parent.componentProps?.activeKey;
                            if (!hasValue) {
                                if (
                                    !Array.isArray(prevActiveKey) ||
                                    prevActiveKey.length !== 0
                                ) {
                                    parent.setComponentProps({
                                        activeKey: []
                                    });
                                }
                            } else {
                                if (
                                    !Array.isArray(prevActiveKey) ||
                                    prevActiveKey.length !== 1 ||
                                    prevActiveKey[0] !== "pane"
                                ) {
                                    parent.setComponentProps({
                                        activeKey: ["pane"]
                                    });
                                }
                            }
                        }
                    });
                });
                field.disposers.push(disposeAutoCollapse);
            }
        }
    });
}
