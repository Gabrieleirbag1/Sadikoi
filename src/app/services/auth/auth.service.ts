import { HttpClient, HttpErrorResponse, HttpResponse } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { firstValueFrom, Subject } from 'rxjs';
import { environment } from '../../../environments/environment';
import { LoggerService } from '../logger/logger.service';
import { Router } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { getDeviceId } from '../../utils/device-id';
import { PushService } from '../push/push.service';
import { clearPostLoginRedirect, takePostLoginRedirect } from '../../utils/post-login-redirect';
import { TutorialService } from '../tutorial/tutorial.service';
import { ReportCategory } from '../feedback/feedback-categories';
import { deviceLanguage, toSupportedLanguage } from '../../utils/language';
import { Capacitor, CapacitorCookies } from '@capacitor/core';

const PUBLIC_ROUTE_PREFIXES = ['/forgot-password', '/reset-password', '/legal', '/privacy', '/terms', '/delete-account'];

@Injectable({
  providedIn: 'root',
})
export class AuthService {
  private readonly logger = inject(LoggerService)
  private readonly httpClient = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly translateService = inject(TranslateService);
  private readonly push = inject(PushService);
  private readonly tutorial = inject(TutorialService);
  private isAuthenticatedFlag = false;
  private readonly languageSaved = new Subject<Language>();
  /** The account's language was changed and saved: content coming from the server (questions) must be fetched again. */
  public readonly languageSaved$ = this.languageSaved.asObservable();

  constructor() {
    this.setup();
  }

  private setup(): void {
    this.initializeAuthState();
    const savedAuthState = localStorage.getItem('isAuthenticated');
    if (savedAuthState) {
      const parsedAuthState = JSON.parse(savedAuthState);
      if (parsedAuthState) {
        const user =JSON.parse(localStorage.getItem('user') || '{}');
        if (Object.keys(user).length === 0 || !user.id) {
          this.logout(false);
        } else {
          this.isAuthenticatedFlag = parsedAuthState;
        }
      }
    }
  }

  private async initializeAuthState(): Promise<void> {
    try {
      const user = await this.fetchUser();
      this.setAuthenticated(!!user);
    } catch (error) {
      // Only the server can say the session is over (401, handled by the auth interceptor). Without a
      // connection the saved state is kept: the connection error screen shows, not the login page.
      this.logger.error('Failed to fetch user:', error);
      if (error instanceof HttpErrorResponse && error.status !== 0 && error.status < 500) {
        this.setAuthenticated(false);
      }
    }
  }

  private setAuthSession(user: any, isAuthenticated: boolean): void {
    localStorage.setItem('user', JSON.stringify(user));
    // The app shows the account's language: the questions come from the server in that language, so
    // after a login on a phone set to another language the rest of the app must switch too.
    if (user) this.setLanguage(user);
    this.setAuthenticated(isAuthenticated);
  }

  public isAuthenticated(): boolean {
    return this.isAuthenticatedFlag;
  }

  private setAuthenticated(isAuthenticated: boolean): void {
    localStorage.setItem('isAuthenticated', JSON.stringify(isAuthenticated));
    this.isAuthenticatedFlag = isAuthenticated;
    if (isAuthenticated) {
      // Mobile app: ask for the notification permission and send this phone's push token.
      this.push.start();
    }
  }

  private getDeviceId(): string {
    return getDeviceId();
  }

  // Helper method to fetch user details, can be used after login to get user info
  public async getUser(): Promise<User | null> {
    try {
      return await this.fetchUser();
    } catch (error) {
      this.logger.error('Failed to fetch user:', error);
      return null;
    }
  }

  /** Like getUser(), but lets the error through (to tell a network failure from a refused session). */
  private async fetchUser(): Promise<User | null> {
    const paylod = { device_id: this.getDeviceId(), device_name: navigator.platform };
    const response = await firstValueFrom(this.httpClient.post<ApiResponse>(`${environment.apiUrl}auth/account/`, paylod, { withCredentials: true }));
    this.logger.debug('Fetched user details:', response);
    this.setLanguage(response.content);
    return response.content || null;
  }

  public clearSessionAndRedirect(): void {
    this.setAuthSession(null, false);
    localStorage.removeItem('user');
    sessionStorage.removeItem('homeState')
    this.clearNativeCookies();
    if (!this.isOnPublicRoute()) {
      this.router.navigate(['/auth']);
    }
  }

  // On the phone, cookies live in the native store (CapacitorCookies). iOS doesn't remove them when the
  // server expires them, so the "remember me" cookie would log the old account back in: removed here.
  private clearNativeCookies(): void {
    if (!Capacitor.isNativePlatform()) return;
    CapacitorCookies.clearAllCookies().catch(error => this.logger.error('Failed to clear cookies:', error));
  }

  // Pages reachable without being logged in: a 401 there must not bounce the user to /auth.
  private isOnPublicRoute(): boolean {
    const path = window.location.pathname;
    return PUBLIC_ROUTE_PREFIXES.some(prefix => path === prefix || path.startsWith(`${prefix}/`));
  }

  public async register(username: string, password: string, confirmPassword: string, email: string, profile_picture: File | null, login: boolean, captchaToken: string | null = null): Promise<HttpResponse<ApiResponse> | null> {
    const formData = new FormData();
    formData.append('username', username);
    formData.append('password', password);
    formData.append('confirm_password', confirmPassword);
    formData.append('email', email);
    formData.append('language', toSupportedLanguage(this.translateService.getCurrentLang()) ?? deviceLanguage());
    formData.append('login', String(login));
    formData.append('device_id', this.getDeviceId());
    formData.append('device_name', navigator.platform);
    if (captchaToken) {
      formData.append('captcha_token', captchaToken);
    }
    if (profile_picture) {
      formData.append('profile_picture', profile_picture);
    }

    try {
      const response = await firstValueFrom(this.httpClient.post<ApiResponse>(`${environment.apiUrl}auth/register/`, formData, { withCredentials: true, observe: 'response' }));
      this.logger.debug('Registration successful:', response);
      if (!response.body) {
        this.logger.error('Registration failed: No response body', response);
        return null;
      }
      return response;
    } catch (error) {
      this.logger.error('Registration failed:', error);
      return null;
    }
  }

  public async updateUser(username: string, email: string, password: string, confirmPassword: string, profile_picture: File | null, language: Language): Promise<boolean> {
    const formData = new FormData();
    formData.append('username', username);
    formData.append('email', email);
    formData.append('language', language);
    if (password) {
      formData.append('password', password);
      formData.append('confirm_password', confirmPassword);
    }
    if (profile_picture) {
      formData.append('profile_picture', profile_picture);
    }

    try {
      const response = await firstValueFrom(this.httpClient.put<ApiResponse>(`${environment.apiUrl}auth/account/`, formData, { withCredentials: true }));
      this.logger.debug('User update successful:', response);
      this.setAuthSession(response.content, true);
      return true;
    } catch (error) {
      this.logger.error('User update failed:', error);
      return false;
    }
  }

  /** Saves only the language (the other account fields are left as they are). */
  public async updateLanguage(language: Language): Promise<boolean> {
    const formData = new FormData();
    formData.append('language', language);
    try {
      const response = await firstValueFrom(this.httpClient.put<ApiResponse>(`${environment.apiUrl}auth/account/`, formData, { withCredentials: true }));
      this.setAuthSession(response.content, true);
      this.languageSaved.next(language);
      return true;
    } catch (error) {
      this.logger.error('Language update failed:', error);
      return false;
    }
  }

  public async forgotPassword(email: string, captchaToken: string | null = null): Promise<boolean> {
    try {
      await firstValueFrom(this.httpClient.post<ApiResponse>(`${environment.apiUrl}auth/security/forgot-password/`, { email, captcha_token: captchaToken }));
      return true;
    } catch (error) {
      this.logger.error('Forgot password request failed:', error);
      return false;
    }
  }

  public async resetPassword(token: string, password: string, confirmPassword: string): Promise<boolean> {
    try {
      await firstValueFrom(this.httpClient.post<ApiResponse>(`${environment.apiUrl}auth/security/reset-password/`, { token, password, confirm_password: confirmPassword }));
      return true;
    } catch (error) {
      this.logger.error('Reset password failed:', error);
      return false;
    }
  }

  public async deleteUser(userInfo: string): Promise<boolean> {
    try {
      const response = await firstValueFrom(this.httpClient.delete<ApiResponse>(`${environment.apiUrl}auth/account/${userInfo}`, { withCredentials: true }));
      this.logger.debug('User deletion successful:', response);
      this.clearSessionAndRedirect();
      return true;
    } catch (error) {
      this.logger.error('User deletion failed:', error);
      return false;
    }
  }

  public async reportUser(reportedUserInfo: string | number, category: ReportCategory, reason: string, groupId: number | null, messageId: number | null): Promise<boolean> {
    const payload = { reported_user_info: String(reportedUserInfo), category, reason, group_id: groupId, message_id: messageId };
    try {
      const response = await firstValueFrom(this.httpClient.post<ApiResponse>(`${environment.apiUrl}auth/security/report-user/`, payload, { withCredentials: true }));
      this.logger.debug('User reported successfully:', response);
      return response.success;
    } catch (error) {
      this.logger.error('Failed to report user:', error);
      return false;
    }
  }

  public async login(username_or_email: string, password: string, remember: boolean, captchaToken: string | null = null): Promise<HttpResponse<ApiResponse> | null> {
    const payload = { username_or_email, password, remember, device_id: this.getDeviceId(), device_name: navigator.platform, captcha_token: captchaToken };

    try {
      const response = await firstValueFrom(this.httpClient.post<ApiResponse>(`${environment.apiUrl}auth/login/`, payload, { withCredentials: true, observe: 'response' }));
      if (!response.body) {
        this.logger.error('Login failed: No response body', response);
        return null;
      }
      if (response.status === 203) {
        this.logger.debug('Device verification required:', response);
        return response;
      }
      this.logger.debug('Login successful:', response);
      this.setAuthSession(response.body.content, true);
      return response;
    } catch (error) {
      this.logger.error('Login failed:', error);
      return null;
    }
  }

  public async googleLogin(token: string): Promise<boolean> {
    const payload = { token, device_id: this.getDeviceId(), device_name: navigator.platform };
    try {
      const response = await firstValueFrom(this.httpClient.post<ApiResponse>(`${environment.apiUrl}auth/google/`, payload, { withCredentials: true }));
      this.logger.debug('Google login successful:', response);
      this.setAuthSession(response.content, true);
      return true;
    } catch (error) {
      this.logger.error('Google login failed:', error);
      return false;
    }
  }

  /** Just logged in: the page the user was sent away from (e.g. an invitation), or the home page. */
  public redirectAfterLogin(): Promise<boolean> {
    const url = takePostLoginRedirect();
    // Account made to answer an invitation: straight to the group, no welcome popup, now or later.
    if (url?.startsWith('/group/invitations/')) this.tutorial.markSeen('welcome');
    return this.router.navigateByUrl(url ?? '/');
  }

  public async logout(forgetDevice: boolean): Promise<void> {
    // Chosen logout: a page saved earlier must not open for the next account.
    clearPostLoginRedirect();
    const payload = { device_id: this.getDeviceId(), device_name: navigator.platform, forget_device: forgetDevice };
    try {
      const response = await firstValueFrom(this.httpClient.post<ApiResponse>(`${environment.apiUrl}auth/logout/`, payload, { withCredentials: true }));
      this.logger.debug('Logout successful:', response);
      this.clearSessionAndRedirect();
    } catch (error) {
      this.logger.error('Logout failed:', error);
    } finally {
      this.clearSessionAndRedirect();
    }
  }

  public async logoutDevices(): Promise<void> {
    clearPostLoginRedirect();
    try {
      const response = await firstValueFrom(this.httpClient.get<ApiResponse>(`${environment.apiUrl}auth/security/logout-devices/`, { withCredentials: true }));
      this.logger.debug('Logout all devices successful:', response);
      this.clearSessionAndRedirect();
    } catch (error) {
      this.logger.error('Logout all devices failed:', error);
    } finally {
      this.clearSessionAndRedirect();
    }
  }

  public async verifyDevice(userInfo: string, code: string): Promise<boolean> {
    const payload = { user_info: userInfo, device_id: this.getDeviceId(), device_name: navigator.platform, code: code };
    try {
      const response = await firstValueFrom(this.httpClient.post<ApiResponse>(`${environment.apiUrl}auth/security/verify-device/`, payload, { withCredentials: true }));
      this.logger.debug('Device verification successful:', response);
      return response.success;
    } catch (error) {
      this.logger.error('Device verification failed:', error);
      return false;
    }
  }

  public async getDevices(): Promise<Device[] | null> {
    try {
      const response = await firstValueFrom(this.httpClient.get<ApiResponse>(`${environment.apiUrl}auth/security/devices/`, { withCredentials: true }));
      this.logger.debug('Fetched devices:', response);
      return response.content || null;
    } catch (error) {
      this.logger.error('Failed to fetch devices:', error);
      return null;
    }
  }
  
  public async revokeDevice(deviceId: string): Promise<boolean> {
    const payload = { device_id: deviceId };
    try {
      const response = await firstValueFrom(this.httpClient.delete<ApiResponse>(`${environment.apiUrl}auth/security/devices/`, { ...{ withCredentials: true }, body: payload }));
      this.logger.debug(`Device ${deviceId} revoked successfully:`, response);
      if (deviceId === this.getDeviceId()) {
        this.clearSessionAndRedirect();
      }
      return response.success;
    } catch (error) {
      this.logger.error(`Failed to revoke device ${deviceId}:`, error);
      return false;
    }
  }

  private setLanguage(user: User): void {
    const language = toSupportedLanguage(user?.language);
    if (language) {
      this.translateService.use(language);
    }
  }
}
