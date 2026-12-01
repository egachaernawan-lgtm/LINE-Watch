/**
 * Access control. The web app runs as its owner ("Execute as: Me") and lets anyone in the company domain open
 * the URL, so every request is checked here against the allow-list in Script properties:
 *   ALLOWED_EMAILS  operators who may use the app (comma separated)
 *   ADMIN_EMAILS    operators who may also run updates and edit settings (phase 2 and later)
 * The script owner is always an admin.
 */

function parseEmails_(value) {
  return String(value || '').split(/[,;\s]+/).map(function (e) { return e.trim().toLowerCase(); }).filter(Boolean);
}

/** Pure: decide what a signed-in email may do. */
function accessFor_(email, allowedList, adminList, ownerEmail) {
  email = String(email || '').trim().toLowerCase();
  if (!email) return { email: '', allowed: false, isAdmin: false };
  var isOwner = email === String(ownerEmail || '').trim().toLowerCase();
  var isAdmin = isOwner || adminList.indexOf(email) >= 0;
  return { email: email, allowed: isAdmin || allowedList.indexOf(email) >= 0, isAdmin: isAdmin };
}

function currentUser_() {
  var props = PropertiesService.getScriptProperties();
  var email = '';
  try { email = Session.getActiveUser().getEmail(); } catch (e) { email = ''; }
  var owner = '';
  try { owner = Session.getEffectiveUser().getEmail(); } catch (e) { owner = ''; }
  return accessFor_(email, parseEmails_(props.getProperty('ALLOWED_EMAILS')), parseEmails_(props.getProperty('ADMIN_EMAILS')), owner);
}

/** Throws unless the caller is on the allow-list. Call first in every function the page can invoke. */
function requireUser_() {
  var user = currentUser_();
  if (!user.allowed) throw new Error('No access for ' + (user.email || 'this account'));
  return user;
}
