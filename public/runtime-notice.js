(function () {
  var active = null;

  function close(node) {
    var box = node || active;
    if (!box) return;
    box.remove();
    if (active === box) active = null;
  }

  function show(opts) {
    var detail;
    close(active);
    var box = document.createElement('div');
    box.className = 'lumi-bootfail' + (opts.tone === 'warning' ? ' lumi-bootfail--asm' : '');
    box.id = opts.id || 'lumi-runtime-notice';
    box.setAttribute('role', opts.tone === 'warning' ? 'alertdialog' : 'status');
    if (opts.tone === 'warning') box.setAttribute('aria-modal', 'false');

    var title = document.createElement('strong');
    title.className = 'lumi-bootfail__title';
    title.textContent = opts.title || '运行提示';
    var message = document.createElement('div');
    message.className = 'lumi-bootfail__msg';
    message.textContent = opts.message || '';
    box.append(title, message);

    if (opts.detail) {
      detail = document.createElement('div');
      detail.className = 'lumi-bootfail__err';
      detail.textContent = opts.detail;
      box.append(detail);
    }

    var actions = document.createElement('div');
    actions.className = 'lumi-bootfail__actions';
    ;(opts.actions || []).forEach(function (item) {
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = item.label;
      if (item.primary) button.className = 'is-primary';
      button.addEventListener('click', function () {
        close(box);
        item.onClick && item.onClick();
      });
      actions.append(button);
    });
    if (actions.childElementCount) box.append(actions);
    document.body.append(box);
    active = box;
    return box;
  }

  window.LumiRuntimeNotice = { show: show, close: close };
})();
