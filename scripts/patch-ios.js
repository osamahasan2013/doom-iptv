// Lets the iOS app reach http IPTV servers, keep audio in background / PiP, and rotate freely.
const fs = require('fs'); const path = require('path');
const plist = path.join(__dirname, '..', 'ios', 'App', 'App', 'Info.plist');
let x = fs.readFileSync(plist, 'utf8');
const add = (key, xml) => { if (!x.includes('<key>' + key + '</key>')) x = x.replace(/<\/dict>\s*<\/plist>\s*$/, `\t<key>${key}</key>\n\t${xml}\n</dict>\n</plist>\n`); };
add('NSAppTransportSecurity', '<dict>\n\t\t<key>NSAllowsArbitraryLoads</key>\n\t\t<true/>\n\t\t<key>NSAllowsArbitraryLoadsInWebContent</key>\n\t\t<true/>\n\t</dict>');
add('UIBackgroundModes', '<array>\n\t\t<string>audio</string>\n\t</array>');
add('UIFileSharingEnabled', '<true/>');
add('UIStatusBarHidden', '<true/>');
add('UIViewControllerBasedStatusBarAppearance', '<false/>');
add('LSSupportsOpeningDocumentsInPlace', '<true/>');
fs.writeFileSync(plist, x);
// the version shown on the iPhone = the release number (1.0.N), not 1.0
const n = parseInt(process.env.DOOM_BUILD || '0', 10);
const pbx = path.join(__dirname, '..', 'ios', 'App', 'App.xcodeproj', 'project.pbxproj');
if (n && fs.existsSync(pbx)) {
  fs.writeFileSync(pbx, fs.readFileSync(pbx, 'utf8').replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = 1.0.${n};`).replace(/CURRENT_PROJECT_VERSION = [^;]+;/g, `CURRENT_PROJECT_VERSION = ${n};`));
  console.log('iOS version 1.0.' + n);
}
console.log('iOS Info.plist patched (http servers, background audio, file sharing)');
