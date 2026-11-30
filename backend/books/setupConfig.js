'use strict';

// A saved ebook setting overrides the original Compose value. Mount destinations remain host-managed.
const options = {
  books_sab_category: ['BOOKS_SAB_CATEGORY', 'books'],
  books_qbt_category: ['BOOKS_QBT_CATEGORY', 'books'],
  books_sab_client_dir: ['BOOKS_SAB_CLIENT_DIR', '/downloads/books'],
  books_qbt_client_dir: ['BOOKS_QBT_CLIENT_DIR', '/downloads/books'],
  books_aa_url: ['BOOKS_AA_URL', ''],
  books_aa_key: ['BOOKS_AA_KEY', ''],
  books_libgen_url: ['BOOKS_LIBGEN_URL', ''],
  books_ddl_file_hosts: ['BOOKS_DDL_FILE_HOSTS', '']
};
function ebookSetting(key, getSetting, env = process.env) {
  const [variable, fallback] = options[key];
  return getSetting?.(key) ?? (env[variable] || fallback);
}
function mapping(protocol, getSetting, env = process.env) {
  const sab = protocol === 'usenet';
  const prefix = sab ? 'books_sab_' : 'books_qbt_';
  const test = env.OMNIBUS_TEST_INSTANCE === '1';
  return {
    category: ebookSetting(prefix+'category',getSetting,env) || 'books',
    client: ebookSetting(prefix+'client_dir',getSetting,env) || '/downloads/books',
    mount: (sab ? env.BOOKS_SAB_MOUNT : env.BOOKS_QBT_MOUNT) || (sab ? '/book-downloads/sab' : '/book-downloads/qbt'),
    host: (sab ? env.BOOKS_SAB_HOST_DIR : env.BOOKS_QBT_HOST_DIR) || (test ? './_test-data/incoming/'+(sab ? 'sab' : 'qbt') : '')
  };
}
module.exports = { options, ebookSetting, mapping };
