import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:supabase_flutter/supabase_flutter.dart';
import 'auth_service.dart';

class EmailService {
  static final EmailService _instance = EmailService._internal();
  factory EmailService() => _instance;
  EmailService._internal();

  static const List<String> _productionApiEndpoints = [
    'https://piggytrunk.site/api/send-email',
    'https://piggy-trunk.vercel.app/api/send-email',
  ];

  static const Duration _requestTimeout = Duration(seconds: 15);

  /// Sends a Welcome / Registration Email when a user signs up
  Future<bool> sendRegistrationEmail({
    required String recipientEmail,
    required String recipientName,
    required String role,
  }) async {
    return _postTemplatedEmail({
      'type': 'registration',
      'to': recipientEmail.trim(),
      'recipientName': recipientName.trim(),
      'role': role.trim(),
    });
  }

  /// Sends an Official Approval Notification Email when Admin approves a user
  Future<bool> sendAccountApprovalEmail({
    required String recipientEmail,
    required String recipientName,
    required String role,
  }) async {
    return _postTemplatedEmail({
      'type': 'account_approval',
      'to': recipientEmail.trim(),
      'recipientName': recipientName.trim(),
      'role': role.trim(),
    });
  }

  /// Sends an Official Rejection Notification Email when Admin declines a user registration
  Future<bool> sendAccountRejectionEmail({
    required String recipientEmail,
    required String recipientName,
    required String role,
  }) async {
    return _postTemplatedEmail({
      'type': 'account_rejection',
      'to': recipientEmail.trim(),
      'recipientName': recipientName.trim(),
      'role': role.trim(),
    });
  }

  /// Sends a Security Notification Email when Admin Email has changed
  Future<bool> sendAdminEmailChangedNotification({
    required String recipientEmail,
    required String adminName,
  }) async {
    return _postTemplatedEmail({
      'type': 'admin_email_changed',
      'to': recipientEmail.trim(),
      'adminName': adminName.trim(),
    });
  }

  /// Sends a 6-digit Password Reset OTP code to the user's email
  Future<bool> sendPasswordResetOtpEmail({
    required String recipientEmail,
    required String otpCode,
    String? recipientName,
    String? userRole,
    bool isAdmin = false,
  }) async {
    return _postTemplatedEmail({
      'type': 'password_reset_otp',
      'to': recipientEmail.trim(),
      'otpCode': otpCode.trim(),
      if (recipientName != null) 'recipientName': recipientName.trim(),
      if (userRole != null) 'userRole': userRole.trim(),
      'isAdmin': isAdmin,
    });
  }

  Future<String?> _resolveAccessToken(String? capturedToken) async {
    if (capturedToken != null && capturedToken.isNotEmpty) {
      return capturedToken;
    }
    try {
      final sessionToken = Supabase.instance.client.auth.currentSession?.accessToken;
      if (sessionToken != null && sessionToken.isNotEmpty) {
        return sessionToken;
      }
    } catch (_) {}

    try {
      final storedToken = await AuthService().getToken();
      if (storedToken != null && storedToken.isNotEmpty) {
        return storedToken;
      }
    } catch (_) {}

    return null;
  }

  bool get _isLocalWebHost {
    if (!kIsWeb) return false;
    final host = Uri.base.host.toLowerCase();
    return host == 'localhost' || host == '127.0.0.1';
  }

  /// Dispatches templated email strictly through authenticated backend endpoints.
  /// No SMTP credentials or email API keys are ever stored or used in client code.
  Future<bool> _postTemplatedEmail(Map<String, dynamic> payload) async {
    // Capture current session token synchronously before any await (e.g. if caller signs out next)
    String? initialToken;
    try {
      initialToken = Supabase.instance.client.auth.currentSession?.accessToken;
    } catch (_) {}

    final token = await _resolveAccessToken(initialToken);
    final recipient = payload['to']?.toString() ?? '';
    final headers = <String, String>{
      'Content-Type': 'application/json',
      if (token != null && token.isNotEmpty) 'Authorization': 'Bearer $token',
    };
    final encodedBody = jsonEncode(payload);

    // 1. Web: optional local dev bridge when developing locally, then Vercel /api/send-email
    if (kIsWeb) {
      if (kDebugMode || _isLocalWebHost) {
        for (final host in ['http://127.0.0.1:3001', 'http://localhost:3001']) {
          try {
            final response = await http
                .post(Uri.parse(host), headers: headers, body: encodedBody)
                .timeout(_requestTimeout);
            if (response.statusCode == 200) {
              debugPrint('[EmailService] Local Bridge Email delivered to: $recipient via $host');
              return true;
            }
          } catch (_) {
            // Continue to next endpoint
          }
        }
      }

      try {
        final response = await http
            .post(Uri.parse('/api/send-email'), headers: headers, body: encodedBody)
            .timeout(_requestTimeout);
        if (response.statusCode == 200) {
          debugPrint('[EmailService] Vercel Serverless Email delivered to: $recipient');
          return true;
        }
        debugPrint(
          '[EmailService] Vercel API responded with status ${response.statusCode}: ${response.body}',
        );
      } catch (vercelErr) {
        debugPrint('[EmailService] Vercel API notice: $vercelErr');
      }
    } else {
      // 2. Native Mobile/Desktop: call production Vercel serverless endpoint
      for (final endpoint in _productionApiEndpoints) {
        try {
          final response = await http
              .post(Uri.parse(endpoint), headers: headers, body: encodedBody)
              .timeout(_requestTimeout);
          if (response.statusCode == 200) {
            debugPrint('[EmailService] Backend API Email delivered to: $recipient via $endpoint');
            return true;
          }
          debugPrint(
            '[EmailService] Backend API ($endpoint) status ${response.statusCode}: ${response.body}',
          );
          // Do not retry secondary mirror on explicit auth/validation rejections
          if (response.statusCode >= 400 && response.statusCode < 500) {
            break;
          }
        } catch (apiErr) {
          debugPrint('[EmailService] Backend API ($endpoint) notice: $apiErr');
        }
      }
    }

    // 3. Fallback: Supabase Edge Function (if deployed)
    try {
      final response = await Supabase.instance.client.functions.invoke(
        'send-email',
        headers: token != null && token.isNotEmpty
            ? {'Authorization': 'Bearer $token'}
            : null,
        body: payload,
      );
      if (response.status == 200) {
        debugPrint('[EmailService] Supabase Edge Function Email sent successfully to $recipient');
        return true;
      }
    } catch (_) {
      // Supabase Edge Function not deployed or unavailable.
    }

    debugPrint('[EmailService] WARNING: All backend email delivery methods failed for recipient: $recipient');
    return false;
  }
}
