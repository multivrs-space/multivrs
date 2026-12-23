# frozen_string_literal: true

module Multivrs
  # For Rails, Sinatra and anything else on Rack: puts whoever is signed in at
  # `request.env["multivrs.user"]`, or nil.
  #
  #   config.middleware.use Multivrs::Middleware, multivrs
  class Middleware
    def initialize(app, multivrs = Multivrs.new)
      @app = app
      @multivrs = multivrs
    end

    def call(env)
      env["multivrs.user"] = @multivrs.auth.from_header(env["HTTP_AUTHORIZATION"])
      @app.call(env)
    end
  end

  # For Rails controllers, with the middleware above.
  #
  #   class OrdersController < ApplicationController
  #     include Multivrs::Controller
  #     before_action :require_sign_in
  #     before_action -> { require_sign_in(permission: "refunds:write") }, only: :refund
  #   end
  module Controller
    def current_user = request.env["multivrs.user"]

    def require_sign_in(role: nil, permission: nil, team: nil)
      return head(:unauthorized) unless current_user

      asked = role || permission || team
      head(:forbidden) if asked && !current_user.allows?(role:, permission:, team:)
    end
  end
end
