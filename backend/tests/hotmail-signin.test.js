import test from 'node:test';
import assert from 'node:assert/strict';

import { detectMsState, maskMatches, extractMsCode, splitEmail, parseRowTime } from '../hotmail-signin.js';

const snap = (over = {}) => ({
    url: 'https://login.live.com/oauth20_authorize.srf',
    text: '',
    hasEmailInput: false,
    hasPasswordInput: false,
    hasCodeInput: false,
    ...over
});

test('splitEmail tách username và domain, chữ thường', () => {
    assert.deepEqual(splitEmail(' Abc.D@FviaInboxes.com '), { username: 'abc.d', domain: 'fviainboxes.com' });
    assert.equal(splitEmail('khong-phai-email'), null);
    assert.equal(splitEmail(null), null);
});

test('maskMatches so mặt nạ của Microsoft với mail thật', () => {
    assert.equal(maskMatches('yu*****@gmail.com', 'yumekute92@gmail.com'), true);
    assert.equal(maskMatches('yu*****@gmail.com', 'rontuesmer@fviainboxes.com'), false);
    assert.equal(maskMatches('ro*******@fviainboxes.com', 'rontuesmer@fviainboxes.com'), true);
    assert.equal(maskMatches('yu*****@gmail.com', null), false);
});

test('extractMsCode lấy mã 6-7 số của Microsoft, bỏ qua năm', () => {
    assert.equal(extractMsCode('Security code: 123456 Thanks, 2026 Microsoft account team'), '123456');
    assert.equal(extractMsCode('Your single-use code is 1234567'), '1234567');
    assert.equal(extractMsCode('Mã bảo mật của bạn: 654321'), '654321');
    assert.equal(extractMsCode('no digits here 2026'), null);
});

test('detectMsState nhận diện từng màn đăng nhập', () => {
    assert.equal(detectMsState(snap({ url: 'https://outlook.live.com/mail/0/', text: 'Inbox' })), 'inbox');
    assert.equal(detectMsState(snap({ url: 'https://outlook.office.com/mail/', text: 'Inbox' })), 'inbox');
    assert.equal(detectMsState(snap({ hasEmailInput: true, text: 'Sign in' })), 'email');
    assert.equal(detectMsState(snap({ hasPasswordInput: true, text: 'Enter password' })), 'password');
    assert.equal(detectMsState(snap({ text: 'Sign in another way\nUse your password\nSend a code to yu*****@gmail.com' })), 'choose_method');
    assert.equal(detectMsState(snap({ text: 'Stay signed in?\nYes\nNo' })), 'stay_signed_in');
    assert.equal(detectMsState(snap({ hasCodeInput: true, text: 'Enter code\nWe sent a code to ro*****@fviainboxes.com' })), 'enter_code');
    assert.equal(detectMsState(snap({ hasEmailInput: true, text: 'Verify your email\nTo verify that this is your email, enter the full address ro*****@fviainboxes.com' })), 'verify_backup_email');
    assert.equal(detectMsState(snap({ text: 'Protect your account\nSkip for now' })), 'skip_prompt');
    assert.equal(detectMsState(snap({ text: 'Set up a passkey\nNot now' })), 'skip_prompt');
    assert.equal(detectMsState(snap({ text: 'Something totally new' })), 'unknown');
    // trang bridge/fido còn trống: chưa có gì để nhận diện
    assert.equal(detectMsState(snap({ url: 'https://login.microsoft.com/x/bridge/fido?fluent=2', text: '' })), 'loading');
});

test('detectMsState: sai mật khẩu', () => {
    assert.equal(detectMsState(snap({ hasPasswordInput: true, text: 'Your account or password is incorrect.' })), 'bad_password');
});

test('detectMsState: màn bắt nhập lại mail nhận mã (địa chỉ che)', () => {
    assert.equal(detectMsState(snap({
        hasEmailInput: true,
        text: "We'll send a verification code to yu*****@gmail.com. To verify this is your email address, enter it here."
    })), 'verify_backup_email');
});

test('detectMsState: hộp thư có tham số login_hint vẫn là inbox', () => {
    assert.equal(detectMsState(snap({ url: 'https://outlook.live.com/mail/?login_hint=abc&nlp=1', text: 'Inbox' })), 'inbox');
    assert.equal(detectMsState(snap({ url: 'https://outlook.live.com/mail/?login_hint=abc', text: '' })), 'inbox');
    assert.notEqual(detectMsState(snap({ url: 'https://login.live.com/oauth20_authorize.srf?next=outlook.live.com/mail', text: 'x' })), 'inbox');
});

test('parseRowTime: thư hôm nay mới hơn thư cũ, bất kể thư nằm ở thư mục nào', () => {
    const now = new Date(2026, 11, 5, 14, 0); // Sat 5 Dec 2026 14:00
    const today = parseRowTime('TikTok Verification code 123456 10:45 AM', now);
    const yesterday = parseRowTime('TikTok Verification code Fri 12/4', now);
    const lastWeek = parseRowTime('TikTok security code Thu 11/26', now);
    const withYear = parseRowTime('TikTok 11/28/2026', now);
    assert.ok(today > yesterday && yesterday > withYear && withYear > lastWeek);
    assert.equal(new Date(today).getHours(), 10);
    assert.equal(parseRowTime('TikTok Nov 28', now) < today, true);
    assert.equal(parseRowTime('không có ngày', now), null);
    assert.equal(new Date(parseRowTime('code 2:05 PM', now)).getHours(), 14);
});

test('detectMsState: màn cập nhật điều khoản của Microsoft', () => {
    assert.equal(detectMsState(snap({ url: 'https://account.live.com/tou/accrue?mkt=EN-US', text: "We're updating our terms\nNext" })), 'terms');
});
