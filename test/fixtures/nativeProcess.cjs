process.once('message', ({ params }) => {
  switch (params) {
    case 'exit':
      process.exit(1);
      break;
    case 'hang':
      setInterval(() => {}, 1000);
      break;
    case 'signal':
      process.kill(process.pid, 'SIGKILL');
      break;
    case 'late-crash':
      process.send({ ok: true }, () => process.exit(1));
      break;
    case 'init-failure':
      process.send({ ok: false, code: 'NATIVE_INIT_FAILED' });
      break;
    default:
      process.send({ ok: true, start: { retcode: '0' }, result: process.env.PRIMUS_TEST_SENTINEL || 'clean' });
  }
});
