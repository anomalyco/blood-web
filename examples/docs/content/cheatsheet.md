## Cheat sheet

Easy to get wrong:

- There are no imports. Write full names such as `web.View`, and list packages under `deps` in `package.blood`.
- `init`, `on`, `draw`, `listen` and `on_mount` can't touch the clock, the network or the disk. Ask with a command.
- `draw` runs on the server and again in the browser. Both have to give the same result.
- `return` inside an element's block leaves only that block.
- A command asks and a subscription receives. The same key ties them together.
- `name: value` arguments work only for options structs. Other defaults are positional.
- `App.new` needs `State: Default`. For starting data use `App.from`, and give `Props` both `web.Wire` and `Default`.
- `dispatch_bare` ignores requests, timers and shortcuts without an error. `dispatch_prod` handles them. `dispatch` adds animation and hot reload.
- Islands hydrate. They don't resume.

### A component and its test

```blood sample=samples/ui/state.blood#timer
```
```blood sample=samples/ui/state.blood#listen
```
```blood sample=samples/ui/state.blood#test
```

### Compile it for the browser

```blood sample=demos/app/app.blood#export
```
```blood sample=demos/app/package.blood
```
```sh
blood build demo.app.bw_call -o target/counter.wasm --emit cdylib \
  --target wasm32-unknown-unknown --opt z --lto full
```

### View

```blood api=pkg/web/view.blood#View.text,View.el,View.class,View.attr,View.link,View.button,View.field,View.checkbox,View.form,View.submit,View.each,View.on,View.on_click
```
```blood api=pkg/web/elements.blood#View.tag,View.cls,View.cls_text,View.void_tag,View.button_with,View.option,View.on_change,View.tap_button
```
```blood api=pkg/web/app.blood#View.mount,App.new,App.from,App.listen,App.on_mount
```

### Ready-made components (`web.ui`)

Keep the value in `State`, call `step` in `on` and `draw` in `draw`, with the same options in both.

```blood api=pkg/web/ui/combobox.blood#Combobox.Item,Combobox.step,Combobox.draw
```
```blood api=pkg/web/ui/dialog.blood#Dialog.show_modal,Dialog.close,Dialog.step,Dialog.draw
```
```blood api=pkg/web/ui/popover.blood#Popover.hide_id,Popover.step,Popover.draw
```
```blood api=pkg/web/ui/sortable.blood#Sortable.step,Sortable.row_attrs,Sortable.draw_handle,Sortable.draw_live,reorder
```
```blood api=pkg/web/ui/inline_edit.blood#InlineEdit.step,InlineEdit.accept,InlineEdit.reject,InlineEdit.draw
```
```blood api=pkg/web/ui/segmented.blood#segmented_step,segmented
```
```blood api=pkg/web/ui/toast.blood#ToastQueue.push,ToastQueue.dismiss,ToastQueue.draw
```

### Commands

```blood api=pkg/web/cmd.blood#Cmds.send,Cmds.focus,Cmds.fetch,Cmds.abort,Cmds.navigate,Cmds.load
```
```blood api=pkg/web/browser.blood#Cmds.show_modal,Cmds.close_dialog,Cmds.scroll_into_view,Cmds.storage_get,Cmds.storage_set,Cmds.clipboard_write,Cmds.broadcast
```

### Subscriptions

```blood api=pkg/web/subs.blood#Subs.response,Subs.events,Subs.after,Subs.every,Subs.shortcut,Subs.online,Subs.visible
```
```blood api=pkg/web/browser_subs.blood#Subs.storage,Subs.clipboard,Subs.media,Subs.intersect,Subs.broadcast
```

### Endpoints, queries and mutations

```blood sample=samples/ui/notes.blood#contract
```
```blood api=pkg/web/query.blood#Query.idle,Query.seeded,Query.load,Query.refresh,Query.cancel,Query.receive
```
```blood api=pkg/web/rpc.blood#Mutation.idle,Mutation.run,Mutation.receive_json
```

### A server

```blood sample=tutorial/step1/server.blood#file
```
```blood api=pkg/web/http/lib.blood#page,see_other,check_csrf
```
```blood api=pkg/web/http/rpc.blood#decode_json_req,encode_json_reply
```
```blood api=pkg/web/http/auth.blood#extract_credential,check_mutation_csrf,session_cookie_header
```

### A static site

```blood sample=samples/server/site.blood#build
```
